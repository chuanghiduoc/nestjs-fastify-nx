import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import request from 'supertest';
import { request as httpRequest, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  cookieHeaderFromSetCookies,
  createTestApp,
  resetRateLimitBudget,
  type TestAppContext,
} from '../test-app';
import { mailedToken, signedSessionToken, signUp } from './security-helpers';

const PASSWORD = 'password1234';
const WRONG_PASSWORD = 'wrong-password-000';

function uniqueEmail(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`;
}
const CREDENTIAL_CHECK_FAILED = 'INVALID_EMAIL_OR_PASSWORD';

function postRaw(
  port: number,
  path: string,
  payload: string,
  headers: Record<string, string> = {},
): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: '127.0.0.1',
        port,
        path,
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(payload),
          connection: 'close',
          ...headers,
        },
      },
      (res) => {
        res.resume();
        res.once('end', () => resolve(res.statusCode ?? 0));
      },
    );
    req.once('error', reject);
    req.end(payload);
  });
}

describe('Auth rate-limit parity', () => {
  let ctx: TestAppContext;
  let accountLimit: number;

  beforeAll(async () => {
    ctx = await createTestApp();
    accountLimit = Number(process.env['AUTH_RATE_LIMIT_MAX']);
  }, 120_000);

  beforeEach(async () => {
    await ctx.cleaner.truncateAll();
    await resetRateLimitBudget();
  });

  async function exhaustAccountBucket(email: string): Promise<void> {
    for (let attempt = 0; attempt < accountLimit; attempt += 1) {
      await request(ctx.app.getHttpServer())
        .post('/api/auth/sign-in/email')
        .send({ email, password: WRONG_PASSWORD });
    }
  }

  async function withListeningServer<R>(fn: (port: number) => Promise<R>): Promise<R> {
    const server = ctx.app.getHttpServer() as Server;
    const startedHere = !server.listening;
    if (startedHere) {
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    }
    try {
      return await fn((server.address() as AddressInfo).port);
    } finally {
      if (startedHere) await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }

  it('refuses a JSON sign-in once the account bucket is exhausted', async () => {
    const email = uniqueEmail('json-bucket');
    await exhaustAccountBucket(email);

    const res = await request(ctx.app.getHttpServer())
      .post('/api/auth/sign-in/email')
      .send({ email, password: WRONG_PASSWORD });

    expect(res.status).toBe(429);
  });

  it('charges a sign-in path with a trailing slash to the same account bucket', async () => {
    const email = uniqueEmail('trailing-slash');
    await exhaustAccountBucket(email);

    const res = await request(ctx.app.getHttpServer())
      .post('/api/auth/sign-in/email/')
      .send({ email, password: WRONG_PASSWORD });

    expect(res.status).toBe(429);
  });

  it('never runs a credential check for a form-encoded sign-in with a repeated email field', async () => {
    const email = uniqueEmail('form-bucket');
    const form = [
      `email=${encodeURIComponent(uniqueEmail('other'))}`,
      `email=${encodeURIComponent(email)}`,
      `password=${WRONG_PASSWORD}`,
    ].join('&');
    await exhaustAccountBucket(email);

    const res = await request(ctx.app.getHttpServer())
      .post('/api/auth/sign-in/email')
      .type('form')
      .send(form);

    expect([400, 415, 422, 429]).toContain(res.status);
    expect(res.body.code).not.toBe(CREDENTIAL_CHECK_FAILED);
  });

  it('answers 400 when the email of a credential request is not a string', async () => {
    const res = await request(ctx.app.getHttpServer())
      .post('/api/auth/sign-in/email')
      .send({ email: [uniqueEmail('array')], password: WRONG_PASSWORD });

    expect(res.status).toBe(400);
  });

  it('counts a credential request against its network before the account bucket sees it', async () => {
    const res = await request(ctx.app.getHttpServer())
      .post('/api/auth/sign-in/email')
      .send({ email: [uniqueEmail('array')], password: WRONG_PASSWORD });

    expect(res.status).toBe(400);
    expect(res.headers['x-ratelimit-limit']).toBe(process.env['AUTH_IP_RATE_LIMIT_MAX']);
  });

  it('does not charge successful sign-ins against the account bucket', async () => {
    const email = uniqueEmail('regular');
    await request(ctx.app.getHttpServer())
      .post('/api/auth/sign-up/email')
      .send({ email, password: PASSWORD, name: 'Regular' })
      .expect(200);
    await ctx.prisma.db.orm.public.User.where({ email }).updateAndCount({ emailVerified: true });

    for (let attempt = 0; attempt <= accountLimit; attempt += 1) {
      await request(ctx.app.getHttpServer())
        .post('/api/auth/sign-in/email')
        .send({ email, password: PASSWORD })
        .expect(200);
    }
  });

  it('still counts failed sign-ins for an account that also signs in successfully', async () => {
    const email = uniqueEmail('mixed');
    await request(ctx.app.getHttpServer())
      .post('/api/auth/sign-up/email')
      .send({ email, password: PASSWORD, name: 'Mixed' })
      .expect(200);
    await ctx.prisma.db.orm.public.User.where({ email }).updateAndCount({ emailVerified: true });
    await request(ctx.app.getHttpServer())
      .post('/api/auth/sign-in/email')
      .send({ email, password: PASSWORD })
      .expect(200);
    await exhaustAccountBucket(email);

    const res = await request(ctx.app.getHttpServer())
      .post('/api/auth/sign-in/email')
      .send({ email, password: PASSWORD });

    expect(res.status).toBe(429);
  });

  it('clears the failed sign-ins of an account once it signs in successfully', async () => {
    const email = uniqueEmail('reset');
    await request(ctx.app.getHttpServer())
      .post('/api/auth/sign-up/email')
      .send({ email, password: PASSWORD, name: 'Reset' })
      .expect(200);
    await ctx.prisma.db.orm.public.User.where({ email }).updateAndCount({ emailVerified: true });

    for (let attempt = 1; attempt < accountLimit; attempt += 1) {
      await request(ctx.app.getHttpServer())
        .post('/api/auth/sign-in/email')
        .send({ email, password: WRONG_PASSWORD })
        .expect(401);
    }
    await request(ctx.app.getHttpServer())
      .post('/api/auth/sign-in/email')
      .send({ email, password: PASSWORD })
      .expect(200);

    for (let attempt = 0; attempt < accountLimit; attempt += 1) {
      await request(ctx.app.getHttpServer())
        .post('/api/auth/sign-in/email')
        .send({ email, password: WRONG_PASSWORD })
        .expect(401);
    }
  });

  describe('when a stranger exhausted the sign-in attempts of an account', () => {
    const signIn = (email: string, password: string, cookie?: string) => {
      const attempt = request(ctx.app.getHttpServer()).post('/api/auth/sign-in/email');
      if (cookie) attempt.set('Cookie', cookie);
      return attempt.send({ email, password });
    };

    const knownDeviceOf = (cookie: string): string => {
      const pair = cookie.split('; ').find((entry) => entry.includes('known_device='));
      if (!pair) throw new Error('known device cookie missing');
      return pair;
    };

    it('lets a known device sign in, and limits its own failures', async () => {
      const owner = await signUp(ctx, 'known-device');
      const device = knownDeviceOf(owner.cookie);
      await exhaustAccountBucket(owner.email);

      await signIn(owner.email, PASSWORD).expect(429);
      await signIn(owner.email, PASSWORD, device).expect(200);

      for (let attempt = 0; attempt < accountLimit; attempt += 1) {
        await signIn(owner.email, WRONG_PASSWORD, device).expect(401);
      }
      await signIn(owner.email, PASSWORD, device).expect(429);
    });

    it('ignores a device that is known to another account', async () => {
      const victim = await signUp(ctx, 'victim');
      const stranger = await signUp(ctx, 'stranger');
      await exhaustAccountBucket(victim.email);

      await signIn(victim.email, PASSWORD, knownDeviceOf(stranger.cookie)).expect(429);
    });

    it('lets the owner in from a new device after a password reset', async () => {
      const { email } = await signUp(ctx, 'reset-unlocks');
      await exhaustAccountBucket(email);
      await request(ctx.app.getHttpServer())
        .post('/api/auth/request-password-reset')
        .send({ email })
        .expect(200);
      const token = await mailedToken(ctx, email, 'password-reset');
      const newPassword = 'another-password-1234';

      const reset = await request(ctx.app.getHttpServer())
        .post('/api/auth/reset-password')
        .send({ token, newPassword })
        .expect(200);
      const device = cookieHeaderFromSetCookies(reset.headers['set-cookie']);

      await signIn(email, newPassword, knownDeviceOf(device)).expect(200);
    });
  });

  it('keeps password reset available for an account whose sign-in bucket is exhausted', async () => {
    const email = uniqueEmail('locked-out');
    await exhaustAccountBucket(email);

    const res = await request(ctx.app.getHttpServer())
      .post('/api/auth/request-password-reset')
      .send({ email });

    expect(res.status).toBe(200);
  });

  it.each([
    '/api/auth/x/../sign-in/email',
    '/api/auth/x/%2e%2e/sign-in/email',
    '/api/%61uth/x/../../auth/sign-in/email',
    '/api/auth/x\\..\\sign-in/email',
  ])('answers 404 for the non-canonical path %s', async (path) => {
    const status = await withListeningServer((port) =>
      postRaw(port, path, JSON.stringify({ email: uniqueEmail('path'), password: PASSWORD })),
    );

    expect(status).toBe(404);
  });

  it.each<Record<string, string>>([
    { host: 'x/api/auth/sign-in/email#' },
    { 'x-forwarded-proto': 'http://x/api/auth/sign-in/email#' },
  ])('answers 400 when a header rewrites the origin: %o', async (headers) => {
    const status = await withListeningServer((port) =>
      postRaw(
        port,
        '/api/auth/get-session',
        JSON.stringify({ email: uniqueEmail('origin'), password: PASSWORD }),
        headers,
      ),
    );

    expect(status).toBe(400);
  });

  it('accepts a Host header that names the default HTTP port', async () => {
    const status = await withListeningServer((port) =>
      postRaw(
        port,
        '/api/auth/sign-in/email',
        JSON.stringify({ email: uniqueEmail('default-port'), password: WRONG_PASSWORD }),
        { host: '127.0.0.1:80' },
      ),
    );

    expect(status).toBe(401);
  });

  it.each([
    '/api/auth/change-password',
    '/api/auth/change-email',
    '/api/auth/verify-password',
    '/api/auth/delete-user',
    '/api/auth/two-factor/verify-totp',
    '/api/auth/two-factor/verify-backup-code',
  ])('applies the strict per-address limit to %s', async (path) => {
    const res = await request(ctx.app.getHttpServer()).post(path).send({});

    expect(res.headers['x-ratelimit-limit']).toBe(process.env['AUTH_IP_RATE_LIMIT_MAX']);
  });

  it('limits the session reads of one user and not of another user on the same address', async () => {
    const heavy = await signUp(ctx, 'heavy-reader');
    const other = await signUp(ctx, 'other-reader');
    const read = (header: string, value: string) =>
      request(ctx.app.getHttpServer()).get('/api/auth/get-session').set(header, value);
    const sessionLimit = Number(process.env['AUTH_SESSION_RATE_LIMIT_MAX']);
    for (let attempt = 0; attempt < sessionLimit; attempt += 1) {
      await read('Cookie', heavy.cookie).expect(200);
    }

    await read('Cookie', heavy.cookie).expect(429);
    await read('Authorization', `Bearer ${signedSessionToken(heavy.cookie)}`).expect(429);
    const res = await read('Cookie', other.cookie).expect(200);
    expect(res.body.user.id).toBe(other.userId);
  });

  it('still serves a canonical path that carries a query string', async () => {
    const res = await request(ctx.app.getHttpServer())
      .get('/api/auth/get-session')
      .query({ disableCookieCache: 'true', next: 'a/../b' });

    expect(res.status).toBe(200);
  });

  it('caps verification emails for one address', async () => {
    const email = uniqueEmail('mailbox');
    const send = () =>
      request(ctx.app.getHttpServer()).post('/api/auth/send-verification-email').send({ email });
    for (let attempt = 0; attempt < accountLimit; attempt += 1) await send();

    const res = await send();

    expect(res.status).toBe(429);
  });

  it('caps email change requests that name one target address', async () => {
    const actor = await signUp(ctx, 'mailbox-change');
    const target = uniqueEmail('mailbox-target');
    const changeTo = (newEmail: string) =>
      request(ctx.app.getHttpServer())
        .post('/api/auth/change-email')
        .set('Cookie', actor.cookie)
        .send({ newEmail });
    for (let attempt = 0; attempt < accountLimit; attempt += 1) await changeTo(target);

    expect((await changeTo(target)).status).toBe(429);
    expect((await changeTo(uniqueEmail('mailbox-other-target'))).status).toBe(200);
  });

  it('refuses to send a deletion link for an account whose email is not verified', async () => {
    const actor = await signUp(ctx, 'unverified-delete');
    await ctx.prisma.db.orm.public.User.where({ id: actor.userId }).updateFirst({
      emailVerified: false,
    });

    const res = await request(ctx.app.getHttpServer())
      .post('/api/auth/delete-user')
      .set('Cookie', actor.cookie)
      .send({ password: PASSWORD });

    expect(res.status).toBe(403);
  });

  it('refuses a dot-segment path to the sign-in endpoint once the account bucket is exhausted', async () => {
    const email = uniqueEmail('path-bucket');
    await exhaustAccountBucket(email);

    const status = await withListeningServer((port) =>
      postRaw(
        port,
        '/api/auth/x/../sign-in/email',
        JSON.stringify({ email, password: WRONG_PASSWORD }),
      ),
    );

    expect([400, 404, 429]).toContain(status);
  });
});
