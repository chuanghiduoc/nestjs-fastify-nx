import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { PLATFORM_ROLES } from '@nestjs-fastify-nx/shared';
import { createTestApp, type TestAppContext } from './test-app';
import { signUp, type Actor } from './security/security-helpers';

const TERMS = '/api/v1/terms';
const DRAFT = { type: 'privacy_policy', version: '2026-01-01', content: 'We keep little data.' };

describe('Terms E2E', () => {
  let ctx: TestAppContext;
  let staff: Actor;
  let customer: Actor;

  beforeAll(async () => {
    ctx = await createTestApp();
  }, 60_000);

  beforeEach(async () => {
    await ctx.cleaner.truncateAll();
    staff = await signUp(ctx, 'staff');
    await ctx.prisma.db.orm.public.User.where({ id: staff.userId }).updateFirst({
      role: PLATFORM_ROLES.ADMIN,
    });
    customer = await signUp(ctx, 'customer');
  });

  const post = (path: string, { cookie }: Actor, body: object = {}) =>
    request(ctx.app.getHttpServer()).post(`${TERMS}${path}`).set('Cookie', cookie).send(body);

  async function read(path: string, { cookie }: Actor): Promise<unknown[]> {
    const res = await request(ctx.app.getHttpServer())
      .get(`${TERMS}${path}`)
      .set('Cookie', cookie)
      .expect(200);
    return res.body.data;
  }

  it('publishes a draft and records the acceptance of the caller only', async () => {
    const { id } = (await post('', staff, DRAFT).expect(201)).body;
    expect(await read('', customer)).toEqual([]);
    await post(`/${id}/accept`, customer).expect(409);

    await post(`/${id}/publish`, staff).expect(200);
    await post(`/${id}/accept`, customer).expect(204);

    expect(await read('', customer)).toMatchObject([{ id, ...DRAFT }]);
    expect(await read('/acceptances', customer)).toMatchObject([
      { termId: id, type: DRAFT.type, version: DRAFT.version },
    ]);
    expect(await read('/acceptances', staff)).toEqual([]);
  });

  it('stores one outbox event with the actor for each change of a term', async () => {
    const { id } = (await post('', staff, DRAFT).expect(201)).body;
    await post(`/${id}/publish`, staff).expect(200);
    await post(`/${id}/publish`, staff).expect(200);

    const rows = await ctx.prisma.db.orm.public.OutboxEvent.where({ aggregateId: id })
      .orderBy((row) => row.id.asc())
      .all();

    expect(rows).toMatchObject([
      { eventType: 'terms.created', organizationId: null },
      { eventType: 'terms.published', organizationId: null },
    ]);
    for (const { payload } of rows) {
      expect(payload).toMatchObject({ payload: { userId: staff.userId, version: DRAFT.version } });
    }
  });

  it.each(['', '/drafts'])('pages through the list at GET /terms%s', async (path) => {
    const publish = path === '';
    for (const version of ['v1', 'v2', 'v3']) {
      await post('', staff, { ...DRAFT, version, publish }).expect(201);
    }
    const page = async (query: object) =>
      (
        await request(ctx.app.getHttpServer())
          .get(`${TERMS}${path}`)
          .query(query)
          .set('Cookie', staff.cookie)
          .expect(200)
      ).body;

    const first = await page({ limit: 2 });
    const second = await page({ limit: 2, startingAfter: first.lastCursor });

    expect([first.hasMore, second.hasMore]).toEqual([true, false]);
    const versions = [...first.data, ...second.data].map(({ version }) => version);
    expect(versions).toEqual(['v3', 'v2', 'v1']);
  });

  it.each([{ limit: 21 }, { startingAfter: 'not-a-cursor' }])(
    'refuses the page %o',
    async (query) => {
      const res = await request(ctx.app.getHttpServer())
        .get(TERMS)
        .query(query)
        .set('Cookie', customer.cookie);

      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(res.status).toBeLessThan(500);
    },
  );

  it('refuses an organization owner who is not platform staff', async () => {
    const { id } = (await post('', staff, DRAFT).expect(201)).body;

    await post('', customer, { ...DRAFT, version: '2026-02-01' }).expect(403);
    await post(`/${id}/publish`, customer).expect(403);

    expect(await read('/drafts', staff)).toMatchObject([{ id, publishedAt: null }]);
  });
});
