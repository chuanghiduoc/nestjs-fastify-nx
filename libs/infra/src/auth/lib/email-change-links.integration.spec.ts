import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createEmailVerificationToken } from 'better-auth/api';
import {
  createMigratedTestDatabase,
  untilLockWaits,
  withDatabase,
} from '@nestjs-fastify-nx/testing';
import { type AuthTestDatabase, startAuthTestDatabase } from '../testing/auth-test-database';
import {
  AUTH_TEST_ORIGIN,
  authTestHeaders,
  createAuthTestInstance,
  type AuthTestInstance,
  type SignedInAccount,
} from '../testing/auth-test-instance';

const FIRST_ADDRESS = 'first@example.test';
const SECOND_ADDRESS = 'second@example.test';
const THIRD_ADDRESS = 'third@example.test';
const FOURTH_ADDRESS = 'fourth@example.test';
const RACE_ADDRESS = 'race@example.test';
const RACE_TARGET = 'race-target@example.test';
const OWNER_ADDRESS = 'owner@example.test';
const OWNER_TARGET = 'owner-target@example.test';
const OTHER_ADDRESS = 'other@example.test';
const MOVING_ADDRESS = 'moving@example.test';
const MOVING_TARGET = 'moving-target@example.test';
const HIJACKER_ADDRESS = 'hijacker@example.test';
const VICTIM_ADDRESS = 'victim@example.test';
const LEGACY_ADDRESS = 'legacy@example.test';
const LEGACY_TARGET = 'legacy-target@example.test';
const LINK_LIFETIME_SECONDS = 60;
const SIGN_IN_FIRST = { statusCode: 401, body: { code: 'UNAUTHORIZED' } };
const WRONG_ACCOUNT = { statusCode: 401, body: { code: 'INVALID_USER' } };
const BAD_LINK = { statusCode: 401, body: { code: 'INVALID_TOKEN' } };
const USED_LINK_RECORD = 'used-email-change-link';

interface SentMail {
  readonly to: string;
  readonly subject: string;
  readonly body: string;
}

describe('Email change links (integration)', () => {
  let database: AuthTestDatabase;
  let databaseUrl: string;
  let instance: AuthTestInstance;
  let sent: SentMail[];
  const send = vi.fn<(mail: SentMail) => Promise<void>>();

  beforeAll(async () => {
    const migrated = await createMigratedTestDatabase();
    databaseUrl = migrated.url;
    database = await startAuthTestDatabase(migrated);
    const home = await database.prisma.db.orm.public.Organization.create({
      name: 'Home',
      slug: 'home',
    });
    instance = await createAuthTestInstance(database.prisma.db, home, { send });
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

  function lastLinkSentTo(address: string): string {
    const link = sent
      .filter((mail) => mail.to === address)
      .at(-1)
      ?.body.match(/verify-email\?token=([^&"]+)/u)?.[1];
    if (!link) throw new Error(`No email change message reached ${address}`);
    return link;
  }

  async function addressOf(account: SignedInAccount): Promise<string> {
    return (await database.prisma.db.orm.public.User.where({ id: account.userId }).firstOrThrow())
      .email;
  }

  function usedLinkRecords(): Promise<number> {
    return database.prisma.db.orm.public.Verification.where({ value: USED_LINK_RECORD })
      .aggregate((rows) => ({ total: rows.count() }))
      .then(({ total }) => total);
  }

  async function markVerified(account: SignedInAccount): Promise<void> {
    await database.prisma.db.orm.public.User.where({ id: account.userId }).updateFirst({
      emailVerified: true,
    });
  }

  function openLink(link: string, cookie?: string): Promise<unknown> {
    return instance.auth.api.verifyEmail({
      query: { token: link },
      headers: authTestHeaders(AUTH_TEST_ORIGIN, cookie),
    });
  }

  async function linkSentToTheNewAddress(
    account: SignedInAccount,
    currentAddress: string,
    newAddress: string,
  ): Promise<string> {
    await instance.auth.api.changeEmail({
      body: { newEmail: newAddress },
      headers: authTestHeaders(AUTH_TEST_ORIGIN, account.cookie),
    });
    await openLink(lastLinkSentTo(currentAddress));
    return lastLinkSentTo(newAddress);
  }

  it('changes the address through the link sent to the old address', async () => {
    const account = await instance.signUp(FIRST_ADDRESS);
    await markVerified(account);
    const link = await linkSentToTheNewAddress(account, FIRST_ADDRESS, SECOND_ADDRESS);

    await openLink(link, account.cookie);

    expect(await addressOf(account)).toBe(SECOND_ADDRESS);
    await expect(instance.signIn(SECOND_ADDRESS)).resolves.toMatchObject({
      userId: account.userId,
    });
  });

  it('keeps the other sessions of a verified account that changes its address', async () => {
    const account = await instance.signUp(MOVING_ADDRESS);
    await markVerified(account);
    const other = await instance.signIn(MOVING_ADDRESS);

    await openLink(
      await linkSentToTheNewAddress(account, MOVING_ADDRESS, MOVING_TARGET),
      account.cookie,
    );

    const session = await instance.auth.api.getSession({
      headers: authTestHeaders(AUTH_TEST_ORIGIN, other.cookie),
    });
    expect(session?.user.email).toBe(MOVING_TARGET);
  });

  it('refuses a link that was already used, although its address is free again', async () => {
    const account = await instance.signUp(THIRD_ADDRESS);
    await markVerified(account);
    const usedLink = await linkSentToTheNewAddress(account, THIRD_ADDRESS, FOURTH_ADDRESS);
    await openLink(usedLink, account.cookie);
    const signedInAgain = await instance.signIn(FOURTH_ADDRESS);
    await openLink(
      await linkSentToTheNewAddress(signedInAgain, FOURTH_ADDRESS, THIRD_ADDRESS),
      signedInAgain.cookie,
    );
    expect(await addressOf(account)).toBe(THIRD_ADDRESS);

    await expect(openLink(usedLink, account.cookie)).rejects.toMatchObject(BAD_LINK);
    await expect(openLink(`${usedLink}=`, account.cookie)).rejects.toMatchObject(BAD_LINK);

    expect(await addressOf(account)).toBe(THIRD_ADDRESS);
  });

  it('keeps a link usable after another signed-in account opened it', async () => {
    const account = await instance.signUp(OWNER_ADDRESS);
    await markVerified(account);
    const other = await instance.signUp(OTHER_ADDRESS);
    const link = await linkSentToTheNewAddress(account, OWNER_ADDRESS, OWNER_TARGET);

    await expect(openLink(link, other.cookie)).rejects.toMatchObject(WRONG_ACCOUNT);
    await openLink(link, account.cookie);

    expect(await addressOf(account)).toBe(OWNER_TARGET);
  });

  it('gives an account no address whose owner opens the link without its session', async () => {
    const hijacker = await instance.signUp(HIJACKER_ADDRESS);
    await markVerified(hijacker);
    const link = await linkSentToTheNewAddress(hijacker, HIJACKER_ADDRESS, VICTIM_ADDRESS);
    const recordsBeforeOpening = await usedLinkRecords();

    await expect(openLink(link)).rejects.toMatchObject(SIGN_IN_FIRST);

    expect(await addressOf(hijacker)).toBe(HIJACKER_ADDRESS);
    expect(await usedLinkRecords()).toBe(recordsBeforeOpening);
    await openLink(link, hijacker.cookie);
    expect(await addressOf(hijacker)).toBe(VICTIM_ADDRESS);
  });

  it('asks for the session also for a change link without a request type', async () => {
    const account = await instance.signUp(LEGACY_ADDRESS);
    await markVerified(account);
    const { secret } = await instance.auth.$context;
    const link = await createEmailVerificationToken(
      secret,
      LEGACY_ADDRESS,
      LEGACY_TARGET,
      LINK_LIFETIME_SECONDS,
      { userId: account.userId },
    );

    await expect(openLink(link)).rejects.toMatchObject(SIGN_IN_FIRST);
    expect(await addressOf(account)).toBe(LEGACY_ADDRESS);

    await openLink(link, account.cookie);
    expect(await addressOf(account)).toBe(LEGACY_TARGET);
  });

  it('accepts the same link only once when two requests open it at the same time', async () => {
    const account = await instance.signUp(RACE_ADDRESS);
    await markVerified(account);
    const link = await linkSentToTheNewAddress(account, RACE_ADDRESS, RACE_TARGET);
    const recordsBeforeOpening = await usedLinkRecords();

    const outcomes = await withDatabase(databaseUrl, async (db) => {
      await db.query('BEGIN');
      await db.query('LOCK TABLE verifications IN SHARE MODE');
      const opened = Promise.allSettled([
        openLink(link, account.cookie),
        openLink(link, account.cookie),
      ]);
      await untilLockWaits(db, 2);
      await db.query('COMMIT');
      return opened;
    });

    expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
    expect(outcomes.find((outcome) => outcome.status === 'rejected')?.reason).toMatchObject(
      BAD_LINK,
    );
    expect(await addressOf(account)).toBe(RACE_TARGET);
    expect(await usedLinkRecords()).toBe(recordsBeforeOpening + 1);
  });
});
