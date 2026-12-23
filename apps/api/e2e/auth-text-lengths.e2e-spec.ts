import { randomBytes } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createTestApp, resetRateLimitBudget, type TestAppContext } from './test-app';
import { signUp, type Actor } from './security/security-helpers';

const text = (length: number) => randomBytes(length).toString('hex').slice(0, length);
const ORDINARY_ROLE = 'reviewer';
const permission = { file: ['read'] };

const LONG_VALUES: [string, object][] = [
  ['organization/create', { name: text(50_000), slug: 'long-name' }],
  ['organization/create', { name: 'Long slug', slug: text(6_000) }],
  ['organization/create-team', { name: text(6_000) }],
  ['organization/invite-member', { email: `${text(6_000)}@example.com`, role: 'member' }],
  ['organization/create-role', { role: text(6_000), permission }],
  ['organization/update-role', { roleName: ORDINARY_ROLE, data: { roleName: text(6_000) } }],
  ['update-user', { image: `https://example.com/${text(50_000)}` }],
];

describe('text lengths on the auth routes', () => {
  let ctx: TestAppContext;
  let owner: Actor;

  const post = (route: string, body: object) =>
    request(ctx.app.getHttpServer())
      .post(`/api/auth/${route}`)
      .set('Cookie', owner.cookie)
      .send(body);

  beforeAll(async () => {
    ctx = await createTestApp();
    await ctx.cleaner.truncateAll();
    owner = await signUp(ctx, 'text-length');
    await resetRateLimitBudget();
    await post('organization/create-role', { role: ORDINARY_ROLE, permission }).expect(200);
  }, 60_000);

  it.each(LONG_VALUES)('refuses a long value on %s', async (route, body) => {
    await resetRateLimitBudget();
    const res = await post(route, body);
    expect(res.status).toBe(422);
    expect(res.body).toMatchObject({ code: 'validation_failed', errors: [{ code: 'too_long' }] });
  });
});
