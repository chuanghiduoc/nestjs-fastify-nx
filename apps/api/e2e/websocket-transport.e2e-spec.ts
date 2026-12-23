import request from 'supertest';
import { beforeAll, it } from 'vitest';
import { createTestApp, type TestAppContext } from './test-app';
import { signUp } from './security/security-helpers';

let ctx: TestAppContext;

beforeAll(async () => {
  ctx = await createTestApp();
}, 60_000);

it('refuses long polling, which needs sticky sessions between replicas', async () => {
  await ctx.cleaner.truncateAll();
  const { cookie } = await signUp(ctx, 'polling');

  await request(ctx.app.getHttpServer())
    .get('/ws/')
    .query({ EIO: '4', transport: 'polling' })
    .set('Cookie', cookie)
    .expect(400);
});
