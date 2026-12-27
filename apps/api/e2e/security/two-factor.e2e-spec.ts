import { createHmac } from 'node:crypto';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request, { type Response } from 'supertest';
import {
  cookieHeaderFromSetCookies,
  createTestApp,
  resetRateLimitBudget,
  type TestAppContext,
} from '../test-app';
import { signUp, TEST_PASSWORD, type Actor } from './security-helpers';

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const PERIOD_MS = 30_000;
const LOCKED_AFTER = 10;
const ATTEMPTS_OF_ONE_SIGN_IN = 5;

function decodeBase32(text: string): Buffer {
  const bits = [...text].map((char) => BASE32.indexOf(char).toString(2).padStart(5, '0')).join('');
  return Buffer.from((bits.match(/.{8}/g) ?? []).map((byte) => parseInt(byte, 2)));
}

function totpCode(totpUri: string): string {
  const secret = new URL(totpUri).searchParams.get('secret') ?? '';
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / PERIOD_MS)));
  const digest = createHmac('sha1', decodeBase32(secret)).update(counter).digest();
  const offset = digest[digest.length - 1] & 0xf;
  return String((digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

function wrongCode(totpUri: string): string {
  return String((Number(totpCode(totpUri)) + 500_000) % 1_000_000).padStart(6, '0');
}

interface ProtectedAccount extends Actor {
  readonly totpUri: string;
  readonly backupCodes: readonly string[];
}

describe('Two-factor sign-in', () => {
  let ctx: TestAppContext;

  beforeAll(async () => {
    ctx = await createTestApp();
  }, 120_000);

  beforeEach(async () => {
    await ctx.cleaner.truncateAll();
    await resetRateLimitBudget();
  });

  const post = (path: string, body: object, cookie = '') =>
    request(ctx.app.getHttpServer()).post(`/api/auth/${path}`).set('Cookie', cookie).send(body);
  const cookiesOf = (response: Response) =>
    cookieHeaderFromSetCookies(response.headers['set-cookie']);
  const signIn = ({ email }: Actor) => post('sign-in/email', { email, password: TEST_PASSWORD });
  const readProfile = (cookie: string) =>
    request(ctx.app.getHttpServer()).get('/api/v1/users/me').set('Cookie', cookie);

  async function protectedAccount(prefix: string): Promise<ProtectedAccount> {
    const actor = await signUp(ctx, prefix);
    const enabled = await post(
      'two-factor/enable',
      { password: TEST_PASSWORD },
      actor.cookie,
    ).expect(200);
    const { totpURI: totpUri, backupCodes } = enabled.body;
    const verified = await post(
      'two-factor/verify-totp',
      { code: totpCode(totpUri) },
      actor.cookie,
    ).expect(200);
    return { ...actor, totpUri, backupCodes, cookie: cookiesOf(verified) };
  }

  it('gives no session for the password alone and a session for the code', async () => {
    const account = await protectedAccount('second-factor');

    const pending = await signIn(account).expect(200);

    expect(pending.body).toEqual({ twoFactorRedirect: true, twoFactorMethods: ['totp'] });
    expect(pending.headers['set-auth-token']).toBeUndefined();
    expect(cookiesOf(pending)).not.toContain('known_device=');
    await readProfile(cookiesOf(pending)).expect(401);

    const completed = await post(
      'two-factor/verify-totp',
      { code: totpCode(account.totpUri) },
      cookiesOf(pending),
    ).expect(200);

    expect(cookiesOf(completed)).toContain('known_device=');
    await readProfile(cookiesOf(completed)).expect(200);
  });

  it('accepts a backup code one time', async () => {
    const account = await protectedAccount('backup-code');
    const [code] = account.backupCodes;
    const useCode = async () =>
      post('two-factor/verify-backup-code', { code }, cookiesOf(await signIn(account)));

    expect((await useCode()).status).toBe(200);
    expect((await useCode()).status).toBe(401);
  });

  it('locks the second factor after repeated wrong codes in more than one sign-in', async () => {
    const account = await protectedAccount('locked-factor');
    for (let failed = 0; failed < LOCKED_AFTER; failed += ATTEMPTS_OF_ONE_SIGN_IN) {
      const cookie = cookiesOf(await signIn(account));
      for (let attempt = 0; attempt < ATTEMPTS_OF_ONE_SIGN_IN; attempt += 1) {
        const code = wrongCode(account.totpUri);
        await post('two-factor/verify-totp', { code }, cookie).expect(401);
      }
    }

    const cookie = cookiesOf(await signIn(account));
    const code = totpCode(account.totpUri);

    await post('two-factor/verify-totp', { code }, cookie).expect(429);
  });

  it('needs the password to turn the second factor off', async () => {
    const account = await protectedAccount('turn-off');

    await post('two-factor/disable', { password: 'wrong-password-000' }, account.cookie).expect(
      400,
    );
    expect((await signIn(account)).body).toMatchObject({ twoFactorRedirect: true });

    await post('two-factor/disable', { password: TEST_PASSWORD }, account.cookie).expect(200);
    expect(cookiesOf(await signIn(account))).toContain('session_token=');
  });

  it('refuses a banned user who has the code', async () => {
    const account = await protectedAccount('banned-factor');
    const cookie = cookiesOf(await signIn(account));
    await ctx.prisma.db.orm.public.User.where({ id: account.userId }).updateFirst({
      status: 'BANNED',
    });

    const code = totpCode(account.totpUri);

    await post('two-factor/verify-totp', { code }, cookie).expect(403);
  });
});
