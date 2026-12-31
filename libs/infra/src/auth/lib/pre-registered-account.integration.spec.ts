import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createEmailVerificationToken } from 'better-auth/api';
import { signJWT } from 'better-auth/crypto';
import {
  createMigratedTestDatabase,
  untilLockWaits,
  withDatabase,
} from '@nestjs-fastify-nx/testing';
import { type AuthTestDatabase, startAuthTestDatabase } from '../testing/auth-test-database';
import {
  AUTH_TEST_ORIGIN,
  AUTH_TEST_PASSWORD,
  authTestHeaders,
  createAuthTestInstance,
  type AuthTestInstance,
  type SignedInAccount,
} from '../testing/auth-test-instance';

const OWNER_PASSWORD = 'owner-password-99';
const LINK_LIFETIME_SECONDS = 60;
const SIGN_IN_FIRST = { statusCode: 401, body: { code: 'UNAUTHORIZED' } };
const WRONG_ACCOUNT = { statusCode: 401, body: { code: 'INVALID_USER' } };
const BAD_LINK = { statusCode: 401, body: { code: 'INVALID_TOKEN' } };
const HELD_INSERT_LOCK = 4242;
const EACH_SESSION = 'sessions FOR EACH ROW';
const EACH_GOOGLE_ACCOUNT = `accounts FOR EACH ROW WHEN (NEW."providerId" = 'google')`;

function refuse(change: string): string {
  return `
    CREATE FUNCTION fixture_fail() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION 'fixture failure';
      END
    $$;
    CREATE TRIGGER a_fixture BEFORE ${change} FOR EACH ROW EXECUTE FUNCTION fixture_fail();
  `;
}

const ACCEPT_CHANGES = 'DROP FUNCTION fixture_fail() CASCADE';

function holdInserts(rows: string): string {
  return `
    CREATE FUNCTION fixture_hold() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        PERFORM pg_advisory_xact_lock(${HELD_INSERT_LOCK});
        RETURN NEW;
      END
    $$;
    CREATE TRIGGER a_fixture BEFORE INSERT ON ${rows} EXECUTE FUNCTION fixture_hold();
    SELECT pg_advisory_lock(${HELD_INSERT_LOCK});
  `;
}

interface SentMail {
  readonly to: string;
  readonly body: string;
}

function encodePart(value: object): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

function googleToken(email: string, subject = `google-${email}`, emailVerified = true): string {
  const profile = { sub: subject, email, name: 'Google user', email_verified: emailVerified };
  return `${encodePart({ alg: 'none' })}.${encodePart(profile)}.signature`;
}

function bearerTokenOf({ cookie }: SignedInAccount): string {
  return decodeURIComponent(cookie.slice(cookie.indexOf('=') + 1));
}

describe('An account that a different person registered first (integration)', () => {
  let database: AuthTestDatabase;
  let databaseUrl: string;
  let instance: AuthTestInstance;
  let sent: SentMail[];
  const send = vi.fn<(mail: SentMail) => Promise<void>>();

  beforeAll(async () => {
    const migrated = await createMigratedTestDatabase();
    databaseUrl = migrated.url;
    database = await startAuthTestDatabase(migrated);
    vi.stubEnv('GOOGLE_CLIENT_ID', 'client');
    vi.stubEnv('GOOGLE_CLIENT_SECRET', 'secret');
    const home = await database.prisma.db.orm.public.Organization.create({
      name: 'Home',
      slug: 'home',
    });
    instance = createAuthTestInstance(database.prisma.db, home, { send });
    const { socialProviders } = await instance.auth.$context;
    const google = socialProviders.find(({ id }) => id === 'google');
    if (!google) throw new Error('The Google provider is not configured');
    google.idToken = { verify: () => Promise.resolve(true) };
  });

  beforeEach(() => {
    sent = [];
    send.mockReset().mockImplementation((mail: SentMail) => {
      sent.push(mail);
      return Promise.resolve();
    });
  });

  afterAll(async () => {
    await database?.close();
  });

  function tokenSentTo(address: string, page: string): string {
    const mail = sent.filter(({ to, body }) => to === address && body.includes(page)).at(-1);
    const token = mail?.body.match(/token=([^&"]+)/u)?.[1];
    if (!token) throw new Error(`No ${page} message reached ${address}`);
    return decodeURIComponent(token);
  }

  function openLink(token: string, cookie?: string): Promise<unknown> {
    return instance.auth.api.verifyEmail({
      query: { token },
      headers: authTestHeaders(AUTH_TEST_ORIGIN, cookie),
    });
  }

  function userOf({ userId }: SignedInAccount) {
    return database.prisma.db.orm.public.User.where({ id: userId }).firstOrThrow();
  }

  async function isVerified(account: SignedInAccount): Promise<boolean> {
    return (await userOf(account)).emailVerified;
  }

  function signInWithGoogle(
    email: string,
    { subject, emailVerified }: { subject?: string; emailVerified?: boolean } = {},
  ): Promise<unknown> {
    return instance.auth.api.signInSocial({
      body: { provider: 'google', idToken: { token: googleToken(email, subject, emailVerified) } },
      headers: authTestHeaders(),
    });
  }

  async function providersOf({ userId }: SignedInAccount): Promise<string[]> {
    const accounts = await database.prisma.db.orm.public.Account.where({ userId })
      .select('providerId')
      .all();
    return accounts.map(({ providerId }) => providerId).sort();
  }

  async function sessionTokensOf(email: string): Promise<string[]> {
    const { orm } = database.prisma.db;
    const { id } = await orm.public.User.where({ email }).firstOrThrow();
    const sessions = await orm.public.Session.where({ userId: id }).select('token').all();
    return sessions.map(({ token }) => token);
  }

  async function isSignedIn({ cookie }: SignedInAccount): Promise<boolean> {
    const headers = authTestHeaders(AUTH_TEST_ORIGIN, cookie);
    return (await instance.auth.api.getSession({ headers })) !== null;
  }

  async function whileInsertWaits(
    rows: string,
    insert: () => Promise<unknown>,
    work: () => Promise<void>,
  ): Promise<void> {
    await withDatabase(databaseUrl, async (db) => {
      await db.query(holdInserts(rows));
      const inserted = insert();
      await untilLockWaits(db, 1);
      await work();
      await db.query(`SELECT pg_advisory_unlock(${HELD_INSERT_LOCK})`);
      await inserted;
      await db.query('DROP FUNCTION fixture_hold() CASCADE');
    });
  }

  async function ownerSession(email: string): Promise<{ cookie: string; token: string }> {
    const { headers } = await signInAsOwner(email);
    const cookie = headers.getSetCookie()[0]?.split(';')[0] ?? '';
    const [token = ''] = decodeURIComponent(cookie.slice(cookie.indexOf('=') + 1)).split('.');
    return { cookie, token };
  }

  async function turnOnTwoFactor(account: SignedInAccount): Promise<void> {
    await instance.auth.api.enableTwoFactor({
      body: { password: AUTH_TEST_PASSWORD },
      headers: authTestHeaders(AUTH_TEST_ORIGIN, account.cookie),
    });
    const { orm } = database.prisma.db;
    await orm.public.TwoFactor.where({ userId: account.userId }).updateFirst({ verified: true });
    await orm.public.User.where({ id: account.userId }).updateFirst({ twoFactorEnabled: true });
  }

  function twoFactorSetups({ userId }: SignedInAccount): Promise<number> {
    return database.prisma.db.orm.public.TwoFactor.where({ userId })
      .aggregate((rows) => ({ total: rows.count() }))
      .then(({ total }) => total);
  }

  async function resetPassword(email: string): Promise<void> {
    await instance.auth.api.requestPasswordReset({ body: { email }, headers: authTestHeaders() });
    await instance.auth.api.resetPassword({
      body: { newPassword: OWNER_PASSWORD, token: tokenSentTo(email, '/reset') },
      headers: authTestHeaders(),
    });
  }

  function signInAsOwner(email: string) {
    return instance.auth.api.signInEmail({
      body: { email, password: OWNER_PASSWORD },
      returnHeaders: true,
    });
  }

  it('does not join the Google sign-in of the owner who opened the link without a session', async () => {
    const email = 'google-owner@example.test';
    const registrant = await instance.signUp(email);

    await expect(openLink(tokenSentTo(email, '/verify-email'))).rejects.toMatchObject(
      SIGN_IN_FIRST,
    );

    expect(await isVerified(registrant)).toBe(false);
    await expect(signInWithGoogle(email)).rejects.toMatchObject({ statusCode: 401 });
    expect(await providersOf(registrant)).toEqual(['credential']);
  });

  it('becomes the account of the owner after a password reset, a sign-in and the same link', async () => {
    const email = 'returning-owner@example.test';
    const registrant = await instance.signUp(email);
    const link = tokenSentTo(email, '/verify-email');
    await expect(openLink(link)).rejects.toMatchObject(SIGN_IN_FIRST);

    await resetPassword(email);
    const { headers } = await signInAsOwner(email);
    const ownerCookie = headers.getSetCookie()[0]?.split(';')[0];
    await expect(openLink(link, registrant.cookie)).rejects.toMatchObject(SIGN_IN_FIRST);
    await openLink(link, ownerCookie);

    expect(await isVerified(registrant)).toBe(true);
    await expect(signInWithGoogle(email)).resolves.toMatchObject({
      user: { id: registrant.userId },
    });
    await expect(instance.signIn(email)).rejects.toMatchObject({ statusCode: 401 });
  });

  it('keeps its address unverified when a different account opens the link', async () => {
    const email = 'linked@example.test';
    const account = await instance.signUp(email);
    const link = tokenSentTo(email, '/verify-email');
    const other = await instance.signUp('stranger@example.test');

    await expect(openLink(link, other.cookie)).rejects.toMatchObject(WRONG_ACCOUNT);

    expect(await isVerified(account)).toBe(false);
    expect(await isVerified(other)).toBe(false);
  });

  it('accepts the link from a bearer session of the account', async () => {
    const email = 'bearer@example.test';
    const account = await instance.signUp(email);
    const headers = new Headers({ authorization: `Bearer ${bearerTokenOf(account)}` });

    await instance.auth.api.verifyEmail({
      query: { token: tokenSentTo(email, '/verify-email') },
      headers,
    });

    expect(await isVerified(account)).toBe(true);
  });

  it('compares the address in any letter case when the link names no user', async () => {
    const account = await instance.signUp('mixed-case@example.test');
    const other = await instance.signUp('mixed-other@example.test');
    const { secret } = await instance.auth.$context;
    const link = await signJWT({ email: 'Mixed-Case@Example.test' }, secret, LINK_LIFETIME_SECONDS);

    await expect(openLink(link, other.cookie)).rejects.toMatchObject(WRONG_ACCOUNT);
    expect(await isVerified(account)).toBe(false);

    await openLink(link, account.cookie);
    expect(await isVerified(account)).toBe(true);
  });

  it('calls a forged or expired link bad before it asks for a sign-in', async () => {
    const email = 'forged@example.test';
    const account = await instance.signUp(email);
    const { secret } = await instance.auth.$context;
    const claims = { userId: account.userId };
    const forged = await createEmailVerificationToken('x'.repeat(32), email, undefined, 60, claims);
    const expired = await createEmailVerificationToken(secret, email, undefined, -60, claims);

    await expect(openLink(forged)).rejects.toMatchObject(BAD_LINK);
    await expect(openLink(expired)).rejects.toMatchObject({ body: { code: 'TOKEN_EXPIRED' } });
    expect(await isVerified(account)).toBe(false);
  });

  it('loses the second factor of the registrant when the owner resets the password', async () => {
    const email = 'locked-out@example.test';
    const registrant = await instance.signUp(email);
    await turnOnTwoFactor(registrant);

    await resetPassword(email);

    expect((await signInAsOwner(email)).response).toMatchObject({
      user: { id: registrant.userId },
    });
    expect((await userOf(registrant)).twoFactorEnabled).toBe(false);
    expect(await twoFactorSetups(registrant)).toBe(0);
  });

  it('keeps the second factor of a verified account after a password reset', async () => {
    const email = 'verified-factor@example.test';
    const account = await instance.signUp(email);
    await openLink(tokenSentTo(email, '/verify-email'), account.cookie);
    await turnOnTwoFactor(account);

    await resetPassword(email);

    expect((await signInAsOwner(email)).response).toMatchObject({ twoFactorRedirect: true });
    expect(await twoFactorSetups(account)).toBe(1);
  });

  it('loses the unverified social account of the registrant when the owner resets the password', async () => {
    const email = 'social-registrant@example.test';
    const registrant = { subject: 'google-registrant', emailVerified: false };
    await expect(signInWithGoogle(email, registrant)).resolves.toMatchObject({ user: { email } });
    const link = tokenSentTo(email, '/verify-email');

    await resetPassword(email);
    const { headers, response } = await signInAsOwner(email);
    await openLink(link, headers.getSetCookie()[0]?.split(';')[0]);

    await expect(signInWithGoogle(email, registrant)).rejects.toMatchObject({ statusCode: 401 });
    await expect(signInWithGoogle(email)).resolves.toMatchObject({
      user: { id: response.user.id },
    });
  });

  it.each([
    {
      kind: 'password',
      register: (email: string) => instance.signUp(email),
      signInLate: (email: string) => instance.signIn(email),
    },
    {
      kind: 'social',
      register: (email: string) =>
        signInWithGoogle(email, { subject: 'google-late', emailVerified: false }),
      signInLate: (email: string) =>
        signInWithGoogle(email, { subject: 'google-late', emailVerified: false }),
    },
  ])(
    'ends the session of a $kind sign-in that was in flight during the reset',
    async ({ kind, register, signInLate }) => {
      const email = `late-${kind}@example.test`;
      await register(email);
      const link = tokenSentTo(email, '/verify-email');
      await whileInsertWaits(
        EACH_SESSION,
        () => signInLate(email),
        () => resetPassword(email),
      );
      expect(await sessionTokensOf(email)).toHaveLength(1);

      const owner = await ownerSession(email);
      await openLink(link, owner.cookie);

      expect(await sessionTokensOf(email)).toEqual([owner.token]);
    },
  );

  it('loses a social account whose registration was in flight during the reset', async () => {
    const email = 'late-registration@example.test';
    const registrant = { subject: 'google-late-registration', emailVerified: false };
    await whileInsertWaits(
      EACH_GOOGLE_ACCOUNT,
      () => signInWithGoogle(email, registrant),
      () => resetPassword(email),
    );
    const link = tokenSentTo(email, '/verify-email');

    await openLink(link, (await ownerSession(email)).cookie);

    await expect(signInWithGoogle(email, registrant)).rejects.toMatchObject({ statusCode: 401 });
    await expect(ownerSession(email)).resolves.toBeDefined();
  });

  it('keeps a social account that the owner linked before the address was verified', async () => {
    const email = 'linked-google@example.test';
    const account = await instance.signUp(email);
    await instance.auth.api.linkSocialAccount({
      body: { provider: 'google', idToken: { token: googleToken(email) } },
      headers: authTestHeaders(AUTH_TEST_ORIGIN, account.cookie),
    });

    await openLink(tokenSentTo(email, '/verify-email'), account.cookie);

    expect(await providersOf(account)).toEqual(['credential', 'google']);
  });

  it('keeps only the bearer session that verified the address, and ends no session after that', async () => {
    const email = 'two-devices@example.test';
    const first = await instance.signUp(email);
    const second = await instance.signIn(email);
    const link = tokenSentTo(email, '/verify-email');
    const open = () =>
      instance.auth.api.verifyEmail({
        query: { token: link },
        headers: new Headers({ authorization: `Bearer ${bearerTokenOf(first)}` }),
      });

    await open();
    expect(await isSignedIn(first)).toBe(true);
    expect(await isSignedIn(second)).toBe(false);

    const third = await instance.signIn(email);
    await open();
    expect(await isSignedIn(first)).toBe(true);
    expect(await isSignedIn(third)).toBe(true);
  });

  it('stays unverified when its other sessions could not end, and the same link works later', async () => {
    const email = 'failed-sign-out@example.test';
    const opener = await instance.signUp(email);
    const other = await instance.signIn(email);
    const link = tokenSentTo(email, '/verify-email');

    await withDatabase(databaseUrl, async (db) => {
      await db.query(refuse('DELETE ON sessions'));
      await expect(openLink(link, opener.cookie)).rejects.toThrow();
      await db.query(ACCEPT_CHANGES);
    });
    expect(await isVerified(opener)).toBe(false);

    await openLink(link, opener.cookie);
    expect(await isVerified(opener)).toBe(true);
    expect(await isSignedIn(other)).toBe(false);
  });

  it('reports a failed removal of the second factor, and the next reset removes it', async () => {
    const email = 'failed-cleanup@example.test';
    const registrant = await instance.signUp(email);
    await turnOnTwoFactor(registrant);

    await withDatabase(databaseUrl, async (db) => {
      await db.query(refuse('UPDATE ON users'));
      await expect(resetPassword(email)).rejects.toThrow();
      await db.query(ACCEPT_CHANGES);
    });
    expect((await userOf(registrant)).twoFactorEnabled).toBe(true);
    expect(await twoFactorSetups(registrant)).toBe(1);

    await resetPassword(email);

    expect((await userOf(registrant)).twoFactorEnabled).toBe(false);
    expect(await twoFactorSetups(registrant)).toBe(0);
  });
});
