import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Client } from 'pg';
import request from 'supertest';
import { EMAIL_TEMPLATES, SYSTEM_ROLES } from '@nestjs-fastify-nx/shared';
import { createTestApp, type TestAppContext } from '../test-app';
import {
  TEST_PASSWORD,
  join,
  mailedToken,
  ownerCount,
  signUp,
  type Actor,
} from './security-helpers';

async function whileMembersAreLocked<T>(requests: () => Promise<T>): Promise<T> {
  const connectionString = process.env['E2E_ADMIN_DATABASE_URL'];
  const [lock, observer] = [new Client({ connectionString }), new Client({ connectionString })];
  await Promise.all([lock.connect(), observer.connect()]);
  try {
    await lock.query('BEGIN');
    await lock.query('LOCK TABLE members IN SHARE MODE');
    const pending = requests();
    await vi.waitFor(async () => {
      const { rows } = await observer.query<{ waiting: number }>(
        `SELECT count(*)::int AS waiting FROM pg_stat_activity
          WHERE wait_event_type = 'Lock' AND datname = current_database()`,
      );
      expect(rows[0]?.waiting).toBe(2);
    }, 5_000);
    await lock.query('COMMIT');
    return await pending;
  } finally {
    await Promise.all([lock.end(), observer.end()]);
  }
}

describe('Organization invariants', () => {
  let ctx: TestAppContext;

  beforeAll(async () => {
    ctx = await createTestApp();
  }, 120_000);

  beforeEach(async () => {
    await ctx.cleaner.truncateAll();
  });

  it('keeps an owner on an organization with members when its only owner deletes their account', async () => {
    const owner = await signUp(ctx, 'sole-owner');
    const colleague = await signUp(ctx, 'colleague');
    await join(ctx, owner, colleague, SYSTEM_ROLES.ADMIN);

    const res = await request(ctx.app.getHttpServer())
      .post('/api/auth/delete-user')
      .set('Cookie', owner.cookie)
      .send({ password: TEST_PASSWORD });

    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: 'organization_owner_required' });
    expect(
      (await ctx.prisma.db.orm.public.Verification.aggregate((rows) => ({ total: rows.count() })))
        .total,
    ).toBe(0);
    expect(await ownerCount(ctx, owner.organizationId)).toBe(1);
  });

  it('refuses a confirmed deletion when the account became the only owner after the email was sent', async () => {
    const owner = await signUp(ctx, 'late-owner');
    await request(ctx.app.getHttpServer())
      .post('/api/auth/delete-user')
      .set('Cookie', owner.cookie)
      .send({ password: TEST_PASSWORD })
      .expect(200);
    const token = await mailedToken(ctx, owner.email, EMAIL_TEMPLATES.ACCOUNT_DELETION);
    const colleague = await signUp(ctx, 'late-colleague');
    await join(ctx, owner, colleague, SYSTEM_ROLES.ADMIN);

    const res = await request(ctx.app.getHttpServer())
      .get('/api/auth/delete-user/callback')
      .query({ token })
      .set('Cookie', owner.cookie);

    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: 'organization_owner_required' });
    expect(
      (
        await ctx.prisma.db.orm.public.User.where({ id: owner.userId }).aggregate((rows) => ({
          total: rows.count(),
        }))
      ).total,
    ).toBe(1);
    expect(await ownerCount(ctx, owner.organizationId)).toBe(1);
  });

  it('lets an owner delete an organization that still has other members', async () => {
    const owner = await signUp(ctx, 'closing-owner');
    const colleague = await signUp(ctx, 'closing-colleague');
    await join(ctx, owner, colleague, SYSTEM_ROLES.ADMIN);

    await request(ctx.app.getHttpServer())
      .post('/api/auth/organization/delete')
      .set('Cookie', owner.cookie)
      .send({ organizationId: owner.organizationId })
      .expect(200);

    const organization = await ctx.prisma.db.orm.public.Organization.where({
      id: owner.organizationId,
    }).first();
    expect(organization).toBeNull();
  });

  it('keeps an owner for the other members when two owners leave at the same time', async () => {
    const first = await signUp(ctx, 'leaving-a');
    const second = await signUp(ctx, 'leaving-b');
    const colleague = await signUp(ctx, 'staying');
    const organizationId = first.organizationId;
    await join(ctx, first, second, SYSTEM_ROLES.OWNER);
    await join(ctx, first, colleague, SYSTEM_ROLES.MEMBER);

    const leave = (cookie: string) =>
      request(ctx.app.getHttpServer())
        .post('/api/auth/organization/leave')
        .set('Cookie', cookie)
        .send({ organizationId });
    const answers = await Promise.all([leave(first.cookie), leave(second.cookie)]);

    expect(answers.filter(({ status }) => status === 200)).toHaveLength(1);
    expect(answers.filter(({ status }) => status >= 500)).toEqual([]);
    expect(await ownerCount(ctx, organizationId)).toBe(1);
  });

  it('keeps an owner when two owners step down at the same time', async () => {
    const first = await signUp(ctx, 'owner-a');
    const second = await signUp(ctx, 'owner-b');
    const organizationId = first.organizationId;
    const secondMemberId = await join(ctx, first, second, SYSTEM_ROLES.OWNER);
    const firstMember = await ctx.prisma.db.orm.public.Member.where({
      organizationId,
      userId: first.userId,
    }).firstOrThrow();

    const stepDown = (cookie: string, memberId: string) =>
      request(ctx.app.getHttpServer())
        .post('/api/auth/organization/update-member-role')
        .set('Cookie', cookie)
        .send({ organizationId, memberId, role: SYSTEM_ROLES.ADMIN });
    await Promise.all([
      stepDown(first.cookie, firstMember.id),
      stepDown(second.cookie, secondMemberId),
    ]);

    expect(await ownerCount(ctx, organizationId)).toBeGreaterThanOrEqual(1);
  });

  it('answers a conflict when two owners demote each other', async () => {
    const first = await signUp(ctx, 'first');
    const second = await signUp(ctx, 'second');
    const { organizationId } = first;
    const secondId = await join(ctx, first, second, SYSTEM_ROLES.OWNER);
    await join(ctx, first, await signUp(ctx, 'third'), SYSTEM_ROLES.MEMBER);
    const { id: firstId } = await ctx.prisma.db.orm.public.Member.where({
      organizationId,
      userId: first.userId,
    }).firstOrThrow();
    const demote = (actor: Actor, memberId: string) =>
      request(ctx.app.getHttpServer())
        .post('/api/auth/organization/update-member-role')
        .set('Cookie', actor.cookie)
        .send({ organizationId, memberId, role: SYSTEM_ROLES.MEMBER })
        .then((res) => res.status);

    const statuses = await whileMembersAreLocked(() =>
      Promise.all([demote(first, secondId), demote(second, firstId)]),
    );

    expect(statuses.sort()).toEqual([200, 409]);
    expect(await ownerCount(ctx, organizationId)).toBe(1);
  });
});
