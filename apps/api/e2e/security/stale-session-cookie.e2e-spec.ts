import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import request from 'supertest';
import { PERMISSIONS, SYSTEM_ROLES } from '@nestjs-fastify-nx/shared';
import { cookieHeaderFromSetCookies, createTestApp, type TestAppContext } from '../test-app';
import { join, signUp, type Actor } from './security-helpers';

const MEMBER_MANAGER_ROLE = 'member-manager';

describe('Stale session cookies on organization routes', () => {
  let ctx: TestAppContext;
  let manager: Actor;
  let memberId: string;
  let cookieOfTargetOrganization: string;

  async function activate(cookie: string, organizationId: string): Promise<string> {
    const res = await request(ctx.app.getHttpServer())
      .post('/api/auth/organization/set-active')
      .set('Cookie', cookie)
      .send({ organizationId })
      .expect(200);
    return [cookie.split('; ')[0], cookieHeaderFromSetCookies(res.headers['set-cookie'])]
      .filter(Boolean)
      .join('; ');
  }

  function promoteSelf(headers: Record<string, string>) {
    return request(ctx.app.getHttpServer())
      .post('/api/auth/organization/update-member-role')
      .set(headers)
      .send({ memberId, role: SYSTEM_ROLES.ADMIN });
  }

  async function currentRole(): Promise<string> {
    const member = await ctx.prisma.db.orm.public.Member.where({ id: memberId }).firstOrThrow();
    return member.role;
  }

  beforeAll(async () => {
    ctx = await createTestApp();
  }, 120_000);

  beforeEach(async () => {
    await ctx.cleaner.truncateAll();
    const owner = await signUp(ctx, 'target-owner');
    manager = await signUp(ctx, 'member-manager');
    memberId = await join(ctx, owner, manager, SYSTEM_ROLES.MEMBER);
    await request(ctx.app.getHttpServer())
      .post('/api/v1/organizations/current/roles')
      .set('Cookie', owner.cookie)
      .send({ role: MEMBER_MANAGER_ROLE, permissions: [PERMISSIONS.MEMBER_UPDATE] })
      .expect(201);
    await ctx.prisma.db.orm.public.Member.where({ id: memberId }).updateFirst({
      role: MEMBER_MANAGER_ROLE,
    });
    cookieOfTargetOrganization = await activate(manager.cookie, owner.organizationId);
  });

  it('refuses a promotion sent with the cookie of an organization that is no longer active', async () => {
    await activate(cookieOfTargetOrganization, manager.organizationId);

    const res = await promoteSelf({ Cookie: cookieOfTargetOrganization, Authorization: 'none' });

    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
    expect(await currentRole()).toBe(MEMBER_MANAGER_ROLE);
  });

  it('refuses a promotion sent with the cookie of a signed-out session', async () => {
    await request(ctx.app.getHttpServer())
      .post('/api/auth/sign-out')
      .set('Cookie', cookieOfTargetOrganization)
      .expect(200);

    const res = await promoteSelf({ Cookie: cookieOfTargetOrganization });

    expect(res.status).toBe(401);
    expect(await currentRole()).toBe(MEMBER_MANAGER_ROLE);
  });
});
