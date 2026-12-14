import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import request from 'supertest';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import { GRAPHQL_PATH } from '../src/common/http/global-prefix';
import {
  createTestApp,
  cookieHeaderFromSetCookies,
  E2E_CORS_ORIGIN,
  resetRateLimitBudget,
  type TestAppContext,
} from './test-app';

// Better Auth mounts its own routes under /api/auth/*. They live OUTSIDE the
// /api/v1 prefix and are not wrapped by ResponseInterceptor — bodies are the
// raw Better Auth shape (e.g. { token, user }), not { data, meta }.
describe('Auth E2E (Better Auth)', () => {
  let ctx: TestAppContext;

  beforeAll(async () => {
    ctx = await createTestApp();
  }, 60_000);

  beforeEach(async () => {
    await ctx.cleaner.truncateAll();
    await resetRateLimitBudget();
  });

  describe('POST /api/auth/sign-up/email', () => {
    it('creates a user and returns a session cookie', async () => {
      const res = await request(ctx.app.getHttpServer())
        .post('/api/auth/sign-up/email')
        .send({ email: 'new@example.com', password: 'password1234', name: 'New User' })
        .expect(200);

      expect(res.body.user).toBeDefined();
      expect(res.body.user.email).toBe('new@example.com');
      expect(res.headers['set-cookie']).toBeDefined();
      const setCookie = Array.isArray(res.headers['set-cookie'])
        ? res.headers['set-cookie'].join('\n')
        : res.headers['set-cookie'];
      expect(setCookie).toMatch(/better-auth\.session_token=/);
    });

    it('atomically writes a users.registered outbox row via the DB trigger', async () => {
      const signup = await request(ctx.app.getHttpServer())
        .post('/api/auth/sign-up/email')
        .send({ email: 'outbox@example.com', password: 'password1234', name: 'Outbox' })
        .expect(200);

      const userId = signup.body.user.id as string;

      const prisma = ctx.app.get(PrismaService).db;
      const rows = await prisma.outboxEvent.findMany({
        where: { eventType: 'users.registered', aggregateId: userId },
      });
      expect(rows).toHaveLength(1);
      const payload = rows[0].payload as {
        eventId: string;
        occurredAt: string;
        payload: { email: string };
      };
      expect(payload.payload.email).toBe('outbox@example.com');
      expect(payload.eventId).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/,
      );
      expect(rows[0].processedAt).toBeNull();
    });

    it('rejects duplicate email with 4xx', async () => {
      await request(ctx.app.getHttpServer())
        .post('/api/auth/sign-up/email')
        .send({ email: 'dup@example.com', password: 'password1234', name: 'Dup' })
        .expect(200);

      const res = await request(ctx.app.getHttpServer())
        .post('/api/auth/sign-up/email')
        .send({ email: 'dup@example.com', password: 'password1234', name: 'Dup' });

      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(res.status).toBeLessThan(500);
    });

    it('rejects passwords shorter than the configured minimum', async () => {
      const res = await request(ctx.app.getHttpServer())
        .post('/api/auth/sign-up/email')
        .send({ email: 'short@example.com', password: 'tiny', name: 'Short' });

      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(res.status).toBeLessThan(500);
    });

    it('emits a users.logged_in outbox row from the sessions trigger on signup', async () => {
      const signup = await request(ctx.app.getHttpServer())
        .post('/api/auth/sign-up/email')
        .send({ email: 'login-trigger@example.com', password: 'password1234', name: 'Login' })
        .expect(200);

      const userId = signup.body.user.id as string;
      const prisma = ctx.app.get(PrismaService).db;
      const rows = await prisma.outboxEvent.findMany({
        where: { eventType: 'users.logged_in', aggregateId: userId },
      });
      expect(rows).toHaveLength(1);
      const payload = rows[0].payload as {
        eventId: string;
        payload: { sessionId: string; ip?: string; userAgent?: string };
      };
      expect(payload.eventId).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/,
      );
      expect(payload.payload.sessionId).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/,
      );
    });
  });

  describe('POST /api/auth/sign-in/email', () => {
    beforeEach(async () => {
      await request(ctx.app.getHttpServer())
        .post('/api/auth/sign-up/email')
        .send({ email: 'user@example.com', password: 'password1234', name: 'User' });
    });

    it('returns a session cookie for valid credentials', async () => {
      const res = await request(ctx.app.getHttpServer())
        .post('/api/auth/sign-in/email')
        .send({ email: 'user@example.com', password: 'password1234' })
        .expect(200);

      expect(res.body.user.email).toBe('user@example.com');
      expect(res.headers['set-cookie']).toBeDefined();
    });

    it('rejects wrong password with 401', async () => {
      await request(ctx.app.getHttpServer())
        .post('/api/auth/sign-in/email')
        .send({ email: 'user@example.com', password: 'wrongpassword' })
        .expect(401);
    });

    it('rejects unknown email with 401', async () => {
      await request(ctx.app.getHttpServer())
        .post('/api/auth/sign-in/email')
        .send({ email: 'unknown@example.com', password: 'password1234' })
        .expect(401);
    });

    // AUTH_RATE_LIMIT_MAX is set to 3 in test-app.ts so the 4th request hits 429.
    it('returns 429 with application/problem+json after exceeding rate limit', async () => {
      const payload = { email: 'ratelimit@example.com', password: 'wrongpassword' };
      for (let i = 0; i < 3; i++) {
        await request(ctx.app.getHttpServer()).post('/api/auth/sign-in/email').send(payload);
      }
      const res = await request(ctx.app.getHttpServer())
        .post('/api/auth/sign-in/email')
        .send(payload)
        .expect(429);

      expect(res.headers['content-type']).toMatch(/application\/problem\+json/);
      expect(res.body.status).toBe(429);
      expect(res.body.title).toBe('Too Many Requests');
      // Same `code` a 429 from the Nest ThrottlerGuard emits — one stable value per status.
      expect(res.body.code).toBe('rate_limited');
      expect(res.body.retryAfter).toBeGreaterThan(0);
    });
  });

  describe('Body size limits', () => {
    it('returns 413 with application/problem+json when JSON body exceeds bodyLimit', async () => {
      // HTTP_BODY_LIMIT_BYTES is set to 64 KB in test-app.ts; send 128 KB payload.
      const oversizedBody = JSON.stringify({ data: 'x'.repeat(130 * 1024) });
      const res = await request(ctx.app.getHttpServer())
        .post('/api/auth/sign-up/email')
        .set('Content-Type', 'application/json')
        .send(oversizedBody)
        .expect(413);

      expect(res.headers['content-type']).toMatch(/application\/problem\+json/);
      expect(res.body.status).toBe(413);
    });
  });

  describe('GET /api/auth/get-session', () => {
    it('returns null session without cookies', async () => {
      const res = await request(ctx.app.getHttpServer()).get('/api/auth/get-session').expect(200);

      // Better Auth returns `null` (or empty object) when no session cookie is present.
      expect(res.body === null || Object.keys(res.body ?? {}).length === 0).toBe(true);
    });

    // Regression: reply.hijack() drops headers buffered via reply.header() (incl. @fastify/cors's
    // Access-Control-*). The handler flushes them onto the raw response before hijacking; without
    // that, credentialed cross-origin auth breaks even though the body is correct.
    it('preserves CORS headers on the hijacked Better Auth response', async () => {
      const res = await request(ctx.app.getHttpServer())
        .get('/api/auth/get-session')
        .set('Origin', E2E_CORS_ORIGIN)
        .expect(200);

      expect(res.headers['access-control-allow-origin']).toBe(E2E_CORS_ORIGIN);
      expect(res.headers['access-control-allow-credentials']).toBe('true');
    });

    it('returns the active session when cookie is forwarded', async () => {
      const signUp = await request(ctx.app.getHttpServer())
        .post('/api/auth/sign-up/email')
        .send({ email: 'session@example.com', password: 'password1234', name: 'Session' })
        .expect(200);

      const cookie = cookieHeaderFromSetCookies(signUp.headers['set-cookie']);
      const res = await request(ctx.app.getHttpServer())
        .get('/api/auth/get-session')
        .set('Cookie', cookie)
        .expect(200);

      expect(res.body.user.email).toBe('session@example.com');
      expect(res.body.session).toBeDefined();
    });
  });

  describe('Password recovery and change', () => {
    async function signUpWithSecondSession(email: string) {
      const signUp = await request(ctx.app.getHttpServer())
        .post('/api/auth/sign-up/email')
        .send({ email, password: 'password1234', name: 'Recovery' })
        .expect(200);
      const firstCookie = cookieHeaderFromSetCookies(signUp.headers['set-cookie']);

      const secondSignIn = await request(ctx.app.getHttpServer())
        .post('/api/auth/sign-in/email')
        .send({ email, password: 'password1234' })
        .expect(200);
      const secondCookie = cookieHeaderFromSetCookies(secondSignIn.headers['set-cookie']);

      return { firstCookie, secondCookie };
    }

    it('revokes every existing session when the password is reset', async () => {
      const email = 'reset-revokes@example.com';
      const { firstCookie, secondCookie } = await signUpWithSecondSession(email);

      await request(ctx.app.getHttpServer())
        .post('/api/auth/request-password-reset')
        .send({ email })
        .expect(200);

      const verification = await ctx.prisma.db.verification.findFirst({
        where: { identifier: { startsWith: 'reset-password:' } },
        orderBy: { createdAt: 'desc' },
      });
      expect(verification).not.toBeNull();
      if (!verification) throw new Error('expected a reset verification row');
      const token = verification.identifier.slice('reset-password:'.length);

      await request(ctx.app.getHttpServer())
        .post('/api/auth/reset-password')
        .send({ token, newPassword: 'newpassword1234' })
        .expect(200);

      await request(ctx.app.getHttpServer())
        .get('/api/v1/users/me')
        .set('Cookie', firstCookie)
        .expect(401);
      await request(ctx.app.getHttpServer())
        .get('/api/v1/users/me')
        .set('Cookie', secondCookie)
        .expect(401);
    });

    it('revokes the other sessions on password change without a client flag', async () => {
      const email = 'change-revokes@example.com';
      const { firstCookie, secondCookie } = await signUpWithSecondSession(email);

      await request(ctx.app.getHttpServer())
        .post('/api/auth/change-password')
        .set('Cookie', firstCookie)
        .send({ currentPassword: 'password1234', newPassword: 'newpassword1234' })
        .expect(200);

      await request(ctx.app.getHttpServer())
        .get('/api/v1/users/me')
        .set('Cookie', secondCookie)
        .expect(401);
    });
  });

  describe('Sign-out flow', () => {
    it('clears session cookies — requests with the cleared cookies return 401', async () => {
      const signUp = await request(ctx.app.getHttpServer())
        .post('/api/auth/sign-up/email')
        .send({ email: 'signout@example.com', password: 'password1234', name: 'Sign Out' })
        .expect(200);

      const cookie = cookieHeaderFromSetCookies(signUp.headers['set-cookie']);

      await request(ctx.app.getHttpServer())
        .get('/api/v1/users/me')
        .set('Cookie', cookie)
        .expect(200);

      const signOut = await request(ctx.app.getHttpServer())
        .post('/api/auth/sign-out')
        .set('Cookie', cookie)
        .expect(200);

      // Sign-out responds with Set-Cookie headers that expire session_token and
      // session_data (Max-Age=0). A real browser replaces its stored cookies
      // with these cleared ones, so subsequent requests carry no valid session.
      // Note: cookieCache is enabled (60s in better-auth.config.ts) — the
      // original sign-up cookie keeps verifying for the cache window because
      // session_data is self-contained and signed; the realistic post-signout
      // state is the cleared cookies the server just sent back.
      const clearedCookie = cookieHeaderFromSetCookies(signOut.headers['set-cookie']);
      expect(clearedCookie).toMatch(/better-auth\.session_token=/);

      await request(ctx.app.getHttpServer())
        .get('/api/v1/users/me')
        .set('Cookie', clearedCookie)
        .expect(401);
    });

    it('emits a users.logged_out outbox row from the sessions trigger on sign-out', async () => {
      const signUp = await request(ctx.app.getHttpServer())
        .post('/api/auth/sign-up/email')
        .send({ email: 'logout-trigger@example.com', password: 'password1234', name: 'Logout' })
        .expect(200);

      const userId = signUp.body.user.id as string;
      const cookie = cookieHeaderFromSetCookies(signUp.headers['set-cookie']);

      await request(ctx.app.getHttpServer())
        .post('/api/auth/sign-out')
        .set('Cookie', cookie)
        .expect(200);

      const prisma = ctx.app.get(PrismaService).db;
      const rows = await prisma.outboxEvent.findMany({
        where: { eventType: 'users.logged_out', aggregateId: userId },
      });
      expect(rows).toHaveLength(1);
      const payload = rows[0].payload as {
        eventId: string;
        payload: { tokenId: string; sessionExpiresAt?: string };
      };
      expect(payload.payload.tokenId).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/,
      );
      // expiresAt is set by Better Auth on session creation, so the trigger
      // always sees it on DELETE — exact value depends on `expiresIn`, just
      // assert it is present and shaped like an ISO instant.
      expect(payload.payload.sessionExpiresAt).toMatch(
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/,
      );
    });
  });

  describe('POST /api/auth/sign-in/social', () => {
    it('returns a provider authorize URL when the provider is configured', async () => {
      const res = await request(ctx.app.getHttpServer())
        .post('/api/auth/sign-in/social')
        .send({ provider: 'google', callbackURL: 'http://localhost:5173/dashboard' })
        .expect(200);

      expect(res.body.redirect).toBe(true);
      expect(res.body.url).toContain('accounts.google.com');
    });

    it('rejects a provider that has no credentials configured', async () => {
      const res = await request(ctx.app.getHttpServer())
        .post('/api/auth/sign-in/social')
        .send({ provider: 'facebook' });

      expect(res.status).toBeGreaterThanOrEqual(400);
    });
  });

  describe('session renewal on business routes', () => {
    const DAY_MS = 24 * 60 * 60 * 1000;
    const SESSION_LIFETIME_MS = 7 * DAY_MS;
    const GRAPHQL_ME = { query: '{ me { id } }' };
    const email = 'renewal@example.com';
    const password = 'password1234';

    async function signIn(rememberMe = true): Promise<{ cookie: string; token: string }> {
      const server = ctx.app.getHttpServer();
      await request(server).post('/api/auth/sign-up/email').send({ email, password, name: 'R' });
      const res = await request(server)
        .post('/api/auth/sign-in/email')
        .send({ email, password, rememberMe })
        .expect(200);
      return {
        cookie: cookieHeaderFromSetCookies(res.headers['set-cookie']),
        token: res.body.token as string,
      };
    }

    async function setRemainingLifetime(remainingMs: number): Promise<void> {
      await ctx.prisma.db.session.updateMany({
        data: { expiresAt: new Date(Date.now() + remainingMs) },
      });
    }

    async function longestRemainingLifetime(): Promise<number> {
      const { _max } = await ctx.prisma.db.session.aggregate({ _max: { expiresAt: true } });
      return (_max.expiresAt?.getTime() ?? 0) - Date.now();
    }

    it.each(['rest', 'graphql'])('sends the renewed cookie once on %s', async (transport) => {
      const { cookie } = await signIn();
      await setRemainingLifetime(5 * DAY_MS);
      const server = ctx.app.getHttpServer();
      const call = (sentCookie: string) =>
        (transport === 'rest'
          ? request(server).get('/api/v1/users/me')
          : request(server).post(GRAPHQL_PATH).send(GRAPHQL_ME)
        )
          .set('Cookie', sentCookie)
          .expect(200);

      const renewed = await call(cookie);

      expect(String(renewed.headers['set-cookie'])).toMatch(
        /better-auth\.session_token=[^;]+;.*Max-Age=604800/,
      );
      expect(await longestRemainingLifetime()).toBeGreaterThan(SESSION_LIFETIME_MS - DAY_MS);

      const next = await call(cookieHeaderFromSetCookies(renewed.headers['set-cookie']));
      expect(next.headers['set-cookie']).toBeUndefined();
    });

    it('renews a bearer session without a cookie', async () => {
      const { token } = await signIn();
      await setRemainingLifetime(5 * DAY_MS);

      const res = await request(ctx.app.getHttpServer())
        .get('/api/v1/users/me')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      expect(res.headers['set-cookie']).toBeUndefined();
      expect(await longestRemainingLifetime()).toBeGreaterThan(SESSION_LIFETIME_MS - DAY_MS);
    });

    it('does not renew a session that the user asked not to remember', async () => {
      const { cookie } = await signIn(false);
      await setRemainingLifetime(DAY_MS / 2);

      const res = await request(ctx.app.getHttpServer())
        .get('/api/v1/users/me')
        .set('Cookie', cookie)
        .expect(200);

      expect(res.headers['set-cookie']).toBeUndefined();
      expect(await longestRemainingLifetime()).toBeLessThan(DAY_MS);
    });

    it.each([
      { state: 'expired', status: 401 },
      { state: 'banned', status: 403 },
    ])('sends no cookie to a caller whose access is $state', async ({ state, status }) => {
      const { cookie } = await signIn();
      await setRemainingLifetime(state === 'expired' ? -DAY_MS : 5 * DAY_MS);
      if (state === 'banned') {
        await ctx.prisma.db.user.updateMany({ data: { status: 'BANNED' } });
      }

      const res = await request(ctx.app.getHttpServer())
        .get('/api/v1/users/me')
        .set('Cookie', cookie)
        .expect(status);

      expect(res.headers['set-cookie']).toBeUndefined();
    });
  });
});
