import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import request from 'supertest';
import { SYSTEM_ROLES } from '@nestjs-fastify-nx/shared';
import { createTestApp, type TestAppContext } from '../test-app';
import { TEST_PASSWORD, join, ownerCount, signUp } from './security-helpers';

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
      await ctx.prisma.db.verification.count({
        where: { identifier: { startsWith: 'delete-account-' } },
      }),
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
    const verification = await ctx.prisma.db.verification.findFirstOrThrow({
      where: { identifier: { startsWith: 'delete-account-' } },
    });
    const colleague = await signUp(ctx, 'late-colleague');
    await join(ctx, owner, colleague, SYSTEM_ROLES.ADMIN);

    const res = await request(ctx.app.getHttpServer())
      .get('/api/auth/delete-user/callback')
      .query({ token: verification.identifier.slice('delete-account-'.length) })
      .set('Cookie', owner.cookie);

    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: 'organization_owner_required' });
    expect(await ctx.prisma.db.user.count({ where: { id: owner.userId } })).toBe(1);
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

    const organization = await ctx.prisma.db.organization.findUnique({
      where: { id: owner.organizationId },
    });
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
    const firstMember = await ctx.prisma.db.member.findFirstOrThrow({
      where: { organizationId, userId: first.userId },
    });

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
});
