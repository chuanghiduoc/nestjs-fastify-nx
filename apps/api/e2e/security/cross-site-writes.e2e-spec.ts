import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import request from 'supertest';
import type { Server } from 'node:http';
import { requestReceiveTimeoutMs } from '../../src/common/http/request-receive-timeout';
import {
  E2E_CORS_ORIGIN,
  cookieHeaderFromSetCookies,
  createTestApp,
  resetRateLimitBudget,
  type TestAppContext,
} from '../test-app';

const FOREIGN_ORIGIN = 'https://evil.example';
const REVOKE_OTHERS = '/api/v1/sessions/revoke-others';
const CROSS_SITE_DETAIL = 'Cross-site requests may not change state.';

describe('Cross-site writes', () => {
  let ctx: TestAppContext;
  let cookie: string;

  beforeAll(async () => {
    ctx = await createTestApp();
  }, 120_000);

  beforeEach(async () => {
    await ctx.cleaner.truncateAll();
    await resetRateLimitBudget();
    const email = `writer-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`;
    const res = await request(ctx.app.getHttpServer())
      .post('/api/auth/sign-up/email')
      .send({ email, password: 'password1234', name: 'Writer' })
      .expect(200);
    await ctx.prisma.db.orm.public.User.where({ email }).updateAndCount({ emailVerified: true });
    cookie = cookieHeaderFromSetCookies(res.headers['set-cookie']);
  });

  const revokeOthers = (headers: Record<string, string>) =>
    request(ctx.app.getHttpServer()).post(REVOKE_OTHERS).set('Cookie', cookie).set(headers);

  it('refuses a cookie-authenticated write sent from a foreign site', async () => {
    const res = await revokeOthers({ Origin: FOREIGN_ORIGIN, 'Sec-Fetch-Site': 'cross-site' });

    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ code: 'forbidden', detail: CROSS_SITE_DETAIL });
  });

  it('refuses a foreign-site write from a browser that sends only Origin', async () => {
    const res = await revokeOthers({ Origin: FOREIGN_ORIGIN });

    expect(res.status).toBe(403);
  });

  it('refuses a foreign-site GraphQL mutation', async () => {
    const res = await request(ctx.app.getHttpServer())
      .post('/graphql')
      .set('Cookie', cookie)
      .set({ Origin: FOREIGN_ORIGIN, 'Sec-Fetch-Site': 'cross-site' })
      .send({ query: '{ __typename }' });

    expect(res.status).toBe(403);
  });

  it('accepts the same write from an allowed origin', async () => {
    const res = await revokeOthers({ Origin: E2E_CORS_ORIGIN, 'Sec-Fetch-Site': 'cross-site' });

    expect(res.status).toBeLessThan(300);
  });

  it('accepts the same write from a client that sends no browser origin headers', async () => {
    const res = await revokeOthers({});

    expect(res.status).toBeLessThan(300);
  });

  it('leaves foreign-site requests under /api/auth/ to the Better Auth origin check', async () => {
    const res = await request(ctx.app.getHttpServer())
      .post('/api/auth/sign-in/email')
      .set({ Origin: FOREIGN_ORIGIN, 'Sec-Fetch-Site': 'cross-site' })
      .send({ email: 'nobody@example.com', password: 'password1234' });

    expect(res.body.detail).not.toBe(CROSS_SITE_DETAIL);
  });

  it('gives up on a request that never finishes arriving', () => {
    const server = ctx.app.getHttpServer() as Server;

    expect(server.requestTimeout).toBe(requestReceiveTimeoutMs());
    expect(server.requestTimeout).toBeGreaterThan(0);
  });

  it('leaves foreign-site reads to the CORS policy', async () => {
    const res = await request(ctx.app.getHttpServer())
      .get('/api/v1/sessions')
      .set('Cookie', cookie)
      .set({ Origin: FOREIGN_ORIGIN, 'Sec-Fetch-Site': 'cross-site' });

    expect(res.status).toBe(200);
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });
});
