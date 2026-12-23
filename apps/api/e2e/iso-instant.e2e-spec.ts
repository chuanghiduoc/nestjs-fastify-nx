import request from 'supertest';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PERMISSIONS } from '@nestjs-fastify-nx/shared';
import {
  cookieHeaderFromSetCookies,
  createTestApp,
  resetRateLimitBudget,
  type TestAppContext,
} from './test-app';

describe('a date that is not an ISO 8601 instant', () => {
  let ctx: TestAppContext;
  let cookie: string;

  beforeAll(async () => {
    ctx = await createTestApp();
  }, 120_000);

  beforeEach(async () => {
    await ctx.cleaner.truncateAll();
    await resetRateLimitBudget();
    const signUp = await request(ctx.app.getHttpServer())
      .post('/api/auth/sign-up/email')
      .send({ email: 'iso-instant@example.com', password: 'password1234', name: 'Iso Instant' })
      .expect(200);
    cookie = cookieHeaderFromSetCookies(signUp.headers['set-cookie']);
  });

  it.each(['-000001-01-01T00:00:00.000Z', '01/02/2026', '5'])(
    'is refused as the start of an audit log filter: %s',
    async (occurredFrom) => {
      const res = await request(ctx.app.getHttpServer())
        .get('/api/v1/audit-logs')
        .query({ occurredFrom })
        .set('Cookie', cookie);

      expect(res.status).toBe(422);
    },
  );

  it('is refused as the expiry of an API key', async () => {
    const res = await request(ctx.app.getHttpServer())
      .post('/api/v1/api-keys')
      .set('Cookie', cookie)
      .send({ name: 'ci', scopes: [PERMISSIONS.FEATURE_FLAG_READ], expiresAt: '03/04/2030' });

    expect(res.status).toBe(422);
  });
});
