import { describe, it, expect, afterAll, beforeAll, beforeEach } from 'vitest';
import { Redis } from 'ioredis';
import request from 'supertest';
import { GRAPHQL_PATH } from '../src/common/http/global-prefix';
import { GRAPHQL_MAX_QUERY_ALIASES, GRAPHQL_MAX_QUERY_DEPTH } from '../src/graphql/graphql.module';
import {
  createTestApp,
  cookieHeaderFromSetCookies,
  resetRateLimitBudget,
  type TestAppContext,
} from './test-app';
import { signUp } from './security/security-helpers';

const REQUEST_ID_FORMAT = /^[a-f0-9]{32}$/;

const LIST_USERS = '{ users(limit: 50) { data { email } } }';

function queryNestedPastDepthLimit(): string {
  const fragments = GRAPHQL_MAX_QUERY_DEPTH - 1;
  return `{ ${'... on Query { '.repeat(fragments)}me { id }${' }'.repeat(fragments)} }`;
}

describe('GraphQL E2E', () => {
  let ctx: TestAppContext;
  let cookie: string;
  let userEmail: string;
  let throttlerRedis: Redis;

  beforeAll(async () => {
    ctx = await createTestApp();
    throttlerRedis = new Redis({
      host: process.env['E2E_REDIS_HOST'],
      port: Number(process.env['E2E_REDIS_PORT']),
      db: 1,
    });
  }, 60_000);

  afterAll(async () => {
    await throttlerRedis?.quit();
  });

  beforeEach(async () => {
    await ctx.cleaner.truncateAll();
    userEmail = `gql-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`;
    const signUp = await request(ctx.app.getHttpServer())
      .post('/api/auth/sign-up/email')
      .send({ email: userEmail, password: 'password1234', name: 'GraphQL User' });
    cookie = cookieHeaderFromSetCookies(signUp.headers['set-cookie']);
  });

  it('returns the GraphQL error envelope for an invalid query instead of a problem document', async () => {
    const res = await request(ctx.app.getHttpServer())
      .post(GRAPHQL_PATH)
      .set('Cookie', cookie)
      .send({ query: '{ me { nope } }' })
      .expect(400);

    expect(res.headers['content-type']).toMatch(/application\/json/);
    expect(res.body.data).toBeNull();
    expect(Array.isArray(res.body.errors)).toBe(true);
    expect(typeof res.body.errors[0].message).toBe('string');
    expect(res.body.errors[0].message).toContain('nope');
    expect(res.body).not.toHaveProperty('code');
    expect(res.headers['x-request-id']).toMatch(REQUEST_ID_FORMAT);
  });

  it('rejects a query nested deeper than GRAPHQL_MAX_QUERY_DEPTH', async () => {
    const res = await request(ctx.app.getHttpServer())
      .post(GRAPHQL_PATH)
      .set('Cookie', cookie)
      .send({ query: queryNestedPastDepthLimit() })
      .expect(400);

    expect(res.body.data).toBeNull();
    expect(res.body.errors[0].message).toMatch(/exceeds the query depth limit/i);
  });

  it('refuses an alias flood before any guard or resolver runs', async () => {
    const aliases = Array.from(
      { length: GRAPHQL_MAX_QUERY_ALIASES + 1 },
      (_, index) => `a${index}: me { id }`,
    ).join(' ');
    await resetRateLimitBudget();

    const res = await request(ctx.app.getHttpServer())
      .post(GRAPHQL_PATH)
      .send({ query: `{ ${aliases} }` })
      .expect(400);

    expect(res.body.data).toBeNull();
    expect(res.body.errors).toHaveLength(1);
    expect(res.body.errors[0].message).toBe(
      `Query uses more than ${GRAPHQL_MAX_QUERY_ALIASES} aliases.`,
    );
    expect(await throttlerRedis.dbsize()).toBe(0);
  });

  it('lets a query within the limits reach the guards', async () => {
    await resetRateLimitBudget();

    await request(ctx.app.getHttpServer())
      .post(GRAPHQL_PATH)
      .send({ query: '{ first: me { id } second: me { id } }' });

    expect(await throttlerRedis.dbsize()).toBeGreaterThan(0);
  });

  it('resolves `me` for a signed-in user and stamps the request id', async () => {
    const res = await request(ctx.app.getHttpServer())
      .post(GRAPHQL_PATH)
      .set('Cookie', cookie)
      .send({ query: '{ me { id email } }' })
      .expect(200);

    expect(res.body.errors).toBeUndefined();
    expect(res.body.data.me.email).toBe(userEmail);
    expect(typeof res.body.data.me.id).toBe('string');
    expect(res.headers['x-request-id']).toMatch(REQUEST_ID_FORMAT);
    expect(res.headers['x-correlation-id']).toBe(res.headers['x-request-id']);
  });

  it('lists only the members of the active organization of the caller', async () => {
    const first = await signUp(ctx, 'gql-first');
    const second = await signUp(ctx, 'gql-second');

    for (const actor of [first, second]) {
      const res = await request(ctx.app.getHttpServer())
        .post(GRAPHQL_PATH)
        .set('Cookie', actor.cookie)
        .send({ query: LIST_USERS })
        .expect(200);

      expect(res.body.errors).toBeUndefined();
      expect(res.body.data.users.data).toEqual([{ email: actor.email }]);
    }
  });

  it('refuses the member list to a role without member:read', async () => {
    const actor = await signUp(ctx, 'gql-no-access');
    await ctx.prisma.db.organizationRole.create({
      data: {
        organizationId: actor.organizationId,
        role: 'no-access',
        permission: JSON.stringify({ file: ['read'] }),
      },
    });
    await ctx.prisma.db.member.updateMany({
      where: { userId: actor.userId },
      data: { role: 'no-access' },
    });

    const res = await request(ctx.app.getHttpServer())
      .post(GRAPHQL_PATH)
      .set('Cookie', actor.cookie)
      .send({ query: LIST_USERS });

    expect(res.body.data).toBeNull();
    expect(res.body.errors).toMatchObject([
      {
        path: ['users'],
        message: 'Insufficient permissions',
        extensions: {
          code: 'forbidden',
          errors: [{ message: 'Insufficient permissions' }],
        },
      },
    ]);
  });

  it('honours a caller-owned X-Correlation-Id on the GraphQL path', async () => {
    const correlationId = `gql-${Date.now()}`;
    const res = await request(ctx.app.getHttpServer())
      .post(GRAPHQL_PATH)
      .set('Cookie', cookie)
      .set('X-Correlation-Id', correlationId)
      .send({ query: '{ me { id } }' })
      .expect(200);

    expect(res.headers['x-correlation-id']).toBe(correlationId);
    expect(res.headers['x-request-id']).toMatch(REQUEST_ID_FORMAT);
  });

  it('says which argument was refused and why', async () => {
    const res = await request(ctx.app.getHttpServer())
      .post(GRAPHQL_PATH)
      .set('Cookie', cookie)
      .send({ query: '{ users(limit: 500) { hasMore } }' });

    expect(res.body.errors[0].extensions).toMatchObject({
      code: 'validation_failed',
      errors: [{ path: 'limit' }],
    });
  });
});
