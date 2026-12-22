import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createTestApp, resetRateLimitBudget, type TestAppContext } from './test-app';
import { signUp } from './security/security-helpers';

const NUL = '\u0000';

describe('NUL character in a request', () => {
  let ctx: TestAppContext;
  let cookie: string;

  beforeAll(async () => {
    ctx = await createTestApp();
    await ctx.cleaner.truncateAll();
    await resetRateLimitBudget();
    ({ cookie } = await signUp(ctx, 'nul-character'));
  }, 60_000);

  it('gets a validation error from an application route', async () => {
    const response = await request(ctx.app.getHttpServer())
      .get('/api/v1/audit-logs')
      .query({ action: NUL })
      .set('Cookie', cookie)
      .expect(422);

    expect(response.body).toMatchObject({
      code: 'validation_failed',
      errors: [{ path: 'action', code: 'invalid_value' }],
    });
  });

  it('gets a validation error from an authentication route', async () => {
    const response = await request(ctx.app.getHttpServer())
      .post('/api/auth/organization/create')
      .set('Cookie', cookie)
      .send({ name: `a${NUL}b`, slug: 'nul-character' })
      .expect(422);

    expect(response.headers['content-type']).toMatch(/application\/problem\+json/);
    expect(response.body).toMatchObject({
      code: 'validation_failed',
      errors: [{ path: 'name', code: 'invalid_value' }],
    });
  });
});
