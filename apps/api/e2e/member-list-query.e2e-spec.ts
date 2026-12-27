import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createTestApp, resetRateLimitBudget, type TestAppContext } from './test-app';
import { signUp } from './security/security-helpers';

const OPERATORS = [
  'eq',
  'ne',
  'lt',
  'lte',
  'gt',
  'gte',
  'in',
  'not_in',
  'contains',
  'starts_with',
  'ends_with',
];

describe('GET /api/auth/organization/list-members', () => {
  let ctx: TestAppContext;
  let member: Awaited<ReturnType<typeof signUp>>;

  beforeAll(async () => {
    ctx = await createTestApp();
    await ctx.cleaner.truncateAll();
    await resetRateLimitBudget();
    member = await signUp(ctx, 'member-list');
  }, 60_000);

  beforeEach(resetRateLimitBudget);

  function list(query: object) {
    return request(ctx.app.getHttpServer())
      .get('/api/auth/organization/list-members')
      .set('Cookie', member.cookie)
      .query(query);
  }

  it.each([
    ['id', '01900000-0000-7000-8000-00000000a001'],
    ['userId', '01900000-0000-7000-8000-00000000a001'],
    ['organizationId', '01900000-0000-7000-8000-00000000a001'],
    ['role', 'owner'],
    ['createdAt', '2026-01-01T00:00:00.000Z'],
    ['unknown', 'x'],
  ])('answers each filter on %s with a result or a validation error', async (field, value) => {
    const queries = OPERATORS.flatMap((filterOperator) =>
      [value, [value, value], 'x', undefined].map((filterValue) => ({
        filterField: field,
        filterOperator,
        filterValue,
      })),
    );

    for (const query of queries) {
      const { status } = await list(query);
      expect.soft([200, 422], JSON.stringify(query)).toContain(status);
    }
  });

  it.each([
    { query: { sortBy: 'unknown' }, path: 'sortBy', code: 'invalid_enum_value' },
    { query: { offset: '-5' }, path: 'offset', code: 'out_of_range' },
    { query: { offset: '99999999999999999999' }, path: 'offset', code: 'out_of_range' },
    { query: { limit: '99999999999999999999' }, path: 'limit', code: 'out_of_range' },
    {
      query: { filterField: 'createdAt', filterValue: '0000-01-01T00:00:00Z' },
      path: 'filterValue',
      code: 'wrong_type',
    },
    {
      query: { filterField: 'createdAt', filterValue: '9999-12-31T23:59:59-14:00' },
      path: 'filterValue',
      code: 'wrong_type',
    },
  ])('refuses the query $query', async ({ query, path, code }) => {
    const { body } = await list(query).expect(422);

    expect(body).toMatchObject({ code: 'validation_failed', errors: [{ path, code }] });
  });

  it('filters and sorts by the fields of a member', async () => {
    const filtered = await list({
      filterField: 'userId',
      filterValue: member.userId,
      sortBy: 'createdAt',
      sortDirection: 'desc',
      limit: '10',
      offset: '0',
    }).expect(200);

    expect(filtered.body).toMatchObject({ total: 1, members: [{ userId: member.userId }] });
  });

  it('filters by the date of the membership', async () => {
    const boundary = '2026-01-01T00:00:00.000Z';
    const since = { filterField: 'createdAt', filterValue: boundary };

    const after = await list({ ...since, filterOperator: 'gte' }).expect(200);
    const before = await list({ ...since, filterOperator: 'lt' }).expect(200);

    expect([after.body.total, before.body.total]).toEqual([1, 0]);
  });
});
