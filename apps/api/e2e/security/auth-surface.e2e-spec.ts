import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { EMAIL_TEMPLATES } from '@nestjs-fastify-nx/shared';
import { cookieHeaderFromSetCookies, createTestApp, type TestAppContext } from '../test-app';
import {
  TEST_PASSWORD,
  mailedToken,
  signUp,
  signedSessionToken,
  uniqueEmail,
} from './security-helpers';

describe('Auth surface hardening', () => {
  let ctx: TestAppContext;

  beforeAll(async () => {
    ctx = await createTestApp();
  }, 120_000);

  beforeEach(async () => {
    await ctx.cleaner.truncateAll();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function banned(prefix: string) {
    const user = await signUp(ctx, prefix);
    await ctx.prisma.db.orm.public.User.where({ id: user.userId }).updateFirst({
      status: 'BANNED',
    });
    return user;
  }

  it('rejects a banned user on Better Auth routes when the session arrives as a cookie', async () => {
    const user = await banned('banned-cookie');

    const res = await request(ctx.app.getHttpServer())
      .get('/api/auth/organization/list')
      .set('Cookie', user.cookie);

    expect(res.status).toBe(403);
  });

  it('rejects a banned user on Better Auth routes when the session arrives as a bearer token', async () => {
    const user = await banned('banned-bearer');

    const res = await request(ctx.app.getHttpServer())
      .get('/api/auth/organization/list')
      .set('Authorization', `Bearer ${signedSessionToken(user.cookie)}`);

    expect(res.status).toBe(403);
  });

  it('keeps session tokens out of the Better Auth session listing', async () => {
    const user = await signUp(ctx, 'listing');
    const rawToken = signedSessionToken(user.cookie).split('.')[0];

    const res = await request(ctx.app.getHttpServer())
      .get('/api/auth/list-sessions')
      .set('Cookie', user.cookie);

    expect(res.status).toBe(404);
    expect(JSON.stringify(res.body)).not.toContain(rawToken);
  });

  it('accepts an active user whose session arrives as a bearer token', async () => {
    const user = await signUp(ctx, 'active-bearer');

    const res = await request(ctx.app.getHttpServer())
      .get('/api/auth/organization/list')
      .set('Authorization', `Bearer ${signedSessionToken(user.cookie)}`);

    expect(res.status).toBe(200);
  });

  it('rejects a session token without its signature', async () => {
    const user = await signUp(ctx, 'raw-bearer');
    const [rawToken] = signedSessionToken(user.cookie).split('.');

    const res = await request(ctx.app.getHttpServer())
      .get('/api/auth/organization/list')
      .set('Authorization', `Bearer ${rawToken}`);

    expect(res.status).toBe(401);
  });

  it('rejects a banned bearer token even when an active session cookie accompanies it', async () => {
    const active = await signUp(ctx, 'active-cookie');
    const user = await banned('banned-mixed');

    const res = await request(ctx.app.getHttpServer())
      .get('/api/auth/organization/list')
      .set('Cookie', active.cookie)
      .set('Authorization', `Bearer ${signedSessionToken(user.cookie)}`);

    expect(res.status).toBe(403);
  });

  it.each([
    { method: 'get', path: 'reference' },
    { method: 'get', path: 'open-api/generate-schema' },
    { method: 'post', path: 'organization/cancel-invitation' },
    { method: 'post', path: 'organization/delete' },
  ] as const)('does not serve $path', async ({ method, path }) => {
    const user = await signUp(ctx, 'closed-route');
    const server = request(ctx.app.getHttpServer());

    await server[method](`/api/auth/${path}`).set('Cookie', user.cookie).expect(404);
  });

  it('stores no mailed token in clear text', async () => {
    const user = await signUp(ctx, 'mailed-token');
    await request(ctx.app.getHttpServer())
      .post('/api/auth/delete-user')
      .set('Cookie', user.cookie)
      .send({ password: TEST_PASSWORD })
      .expect(200);
    const token = await mailedToken(ctx, user.email, EMAIL_TEMPLATES.ACCOUNT_DELETION);

    const stored = await ctx.prisma.db.orm.public.Verification.select('identifier').all();

    expect(stored).toHaveLength(1);
    expect(stored[0]?.identifier).not.toContain(token);
  });

  it('stores no identity token of a social sign-in', async () => {
    const email = uniqueEmail('google');
    const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const claims = {
      iss: 'https://accounts.google.com',
      aud: 'e2e-google-client-id',
      sub: email,
      email,
      email_verified: true,
      name: 'Google Person',
    };
    const idToken = `${encode({ alg: 'RS256', kid: 'fixture' })}.${encode(claims)}.signature`;
    const original = globalThis.fetch;
    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      if (!url.startsWith('https://oauth2.googleapis.com/token')) return original(input, init);
      return Promise.resolve(
        Response.json({ access_token: 'fixture', id_token: idToken, token_type: 'Bearer' }),
      );
    });
    const start = await request(ctx.app.getHttpServer())
      .post('/api/auth/sign-in/social')
      .send({ provider: 'google', callbackURL: '/dashboard' })
      .expect(200);

    await request(ctx.app.getHttpServer())
      .get('/api/auth/callback/google')
      .query({ code: 'fixture', state: new URL(start.body.url).searchParams.get('state') ?? '' })
      .set('Cookie', cookieHeaderFromSetCookies(start.headers['set-cookie']))
      .expect(302);

    const account = await ctx.prisma.db.orm.public.Account.where((row) =>
      row.user.some({ email }),
    ).firstOrThrow();
    expect(account.idToken).toBeNull();
  });
});
