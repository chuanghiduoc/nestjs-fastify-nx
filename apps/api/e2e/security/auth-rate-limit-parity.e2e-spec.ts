import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import request from 'supertest';
import { request as httpRequest, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createTestApp, resetRateLimitBudget, type TestAppContext } from '../test-app';
import { signUp } from './security-helpers';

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
  ])('applies the strict per-address limit to %s', async (path) => {
    const res = await request(ctx.app.getHttpServer()).post(path).send({});

    expect(res.headers['x-ratelimit-limit']).toBe(process.env['AUTH_IP_RATE_LIMIT_MAX']);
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
