import request from 'supertest';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  cookieHeaderFromSetCookies,
  createTestApp,
  resetRateLimitBudget,
  type TestAppContext,
} from './test-app';

describe('a JSON body with very many fields', () => {
  let ctx: TestAppContext;

  beforeAll(async () => {
    ctx = await createTestApp();
  }, 120_000);

  beforeEach(async () => {
    await ctx.cleaner.truncateAll();
    await resetRateLimitBudget();
  });

  it('gets one short refusal instead of one error for each field', async () => {
    const signUp = await request(ctx.app.getHttpServer())
      .post('/api/auth/sign-up/email')
      .send({ email: 'many-fields@example.com', password: 'password1234', name: 'Many Fields' })
      .expect(200);
    const body = Object.fromEntries(Array.from({ length: 5_000 }, (_, index) => [`f${index}`, 1]));

    const res = await request(ctx.app.getHttpServer())
      .post('/api/v1/api-keys')
      .set('Cookie', cookieHeaderFromSetCookies(signUp.headers['set-cookie']))
      .send(body);

    expect({ status: res.status, short: res.text.length < 1_000 }).toEqual({
      status: 413,
      short: true,
    });
  });
});
