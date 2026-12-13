import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { ERROR_CODES } from '@nestjs-fastify-nx/contracts';
import {
  cookieHeaderFromSetCookies,
  createTestApp,
  resetRateLimitBudget,
  type TestAppContext,
} from './test-app';

describe('Atomic authentication mutations', () => {
  let ctx: TestAppContext;

  beforeAll(async () => {
    // test-app owns this process-wide instance; closing it here breaks the next suite.
    ctx = await createTestApp();
  }, 60_000);

  beforeEach(async () => {
    await ctx.cleaner.truncateAll();
    await resetRateLimitBudget();
  });

  async function register(email: string) {
    const response = await request(ctx.app.getHttpServer())
      .post('/api/auth/sign-up/email')
      .send({ email, password: 'password1234', name: 'Transaction Fixture' })
      .expect(200);
    const user = await ctx.prisma.db.user.findUniqueOrThrow({
      where: { email },
      select: { id: true },
    });
    const membership = await ctx.prisma.db.member.findFirstOrThrow({
      where: { userId: user.id, role: 'owner' },
      select: { organizationId: true },
    });
    return {
      ...user,
      ...membership,
      cookie: cookieHeaderFromSetCookies(response.headers['set-cookie']),
    };
  }

  it('leaves the account and its confirmation usable when membership prevents deletion', async () => {
    const owner = await register('delete-owner@example.test');
    const other = await register('delete-other@example.test');
    const token = 'fixture-account-deletion-token';
    const verification = await ctx.prisma.db.verification.create({
      data: {
        identifier: 'delete-account-' + token,
        value: owner.id,
        expiresAt: new Date(Date.now() + 60_000),
      },
    });
    await ctx.prisma.db.member.create({
      data: { userId: other.id, organizationId: owner.organizationId, role: 'member' },
    });

    const denied = await request(ctx.app.getHttpServer())
      .get('/api/auth/delete-user/callback')
      .set('Cookie', owner.cookie)
      .query({ token })
      .expect(409);

    expect(denied.body).toMatchObject({ code: ERROR_CODES.ORGANIZATION_OWNER_REQUIRED });
    expect(denied.headers['set-cookie']).toBeUndefined();
    expect(await ctx.prisma.db.user.count({ where: { id: owner.id } })).toBe(1);
    expect(await ctx.prisma.db.account.count({ where: { userId: owner.id } })).toBe(1);
    expect(await ctx.prisma.db.session.count({ where: { userId: owner.id } })).toBe(1);
    expect(await ctx.prisma.db.member.count({ where: { userId: owner.id } })).toBe(1);
    expect(await ctx.prisma.db.verification.count({ where: { id: verification.id } })).toBe(1);

    await ctx.prisma.db.member.update({
      where: {
        organizationId_userId: { organizationId: owner.organizationId, userId: other.id },
      },
      data: { role: 'owner' },
    });
    await request(ctx.app.getHttpServer())
      .get('/api/auth/delete-user/callback')
      .set('Cookie', owner.cookie)
      .query({ token })
      .expect(200);
    expect(await ctx.prisma.db.user.count({ where: { id: owner.id } })).toBe(0);
    expect(await ctx.prisma.db.verification.count({ where: { id: verification.id } })).toBe(0);
  });

  it('rolls back team assignment and invitation status when membership cannot be created', async () => {
    const owner = await register('invite-owner@example.test');
    const email = 'invite-member@example.test';
    const invitee = await register(email);
    await ctx.prisma.db.user.update({
      where: { id: invitee.id },
      data: { emailVerified: true },
    });
    const team = await ctx.prisma.db.team.create({
      data: { name: 'Transaction Team', organizationId: owner.organizationId },
    });
    const invitation = await ctx.prisma.db.invitation.create({
      data: {
        organizationId: owner.organizationId,
        inviterId: owner.id,
        email,
        role: 'member',
        teamId: team.id,
        expiresAt: new Date(Date.now() + 60_000),
      },
    });
    await ctx.prisma.db.member.create({
      data: { userId: invitee.id, organizationId: owner.organizationId, role: 'member' },
    });

    const signIn = await request(ctx.app.getHttpServer())
      .post('/api/auth/sign-in/email')
      .send({ email, password: 'password1234' })
      .expect(200);
    const rejected = await request(ctx.app.getHttpServer())
      .post('/api/auth/organization/accept-invitation')
      .set('Cookie', cookieHeaderFromSetCookies(signIn.headers['set-cookie']))
      .send({ invitationId: invitation.id })
      .expect(500);

    expect(rejected.headers['set-cookie']).toBeUndefined();
    expect(
      await ctx.prisma.db.invitation.findUnique({ where: { id: invitation.id } }),
    ).toMatchObject({
      status: 'pending',
    });
    expect(
      await ctx.prisma.db.teamMember.count({ where: { teamId: team.id, userId: invitee.id } }),
    ).toBe(0);
    expect(await ctx.prisma.db.team.findUnique({ where: { id: team.id } })).toMatchObject({
      memberCount: 0,
    });
    expect(
      await ctx.prisma.db.session.count({ where: { userId: invitee.id, activeTeamId: team.id } }),
    ).toBe(0);
  });
});
