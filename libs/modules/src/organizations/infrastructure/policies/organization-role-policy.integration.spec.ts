import { all } from '@prisma/orm-postgres/orm-client';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { I18nService } from 'nestjs-i18n';
import {
  createMigratedTestDatabase,
  DatabaseCleaner,
  apiRoleUrl,
  startBehindLock,
  withDatabase,
} from '@nestjs-fastify-nx/testing';
import type { TestDatabase } from '@nestjs-fastify-nx/testing';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import { ERROR_CODES } from '@nestjs-fastify-nx/contracts';
import {
  PERMISSIONS,
  SYSTEM_ROLES,
  groupPermissionsByResource,
  type Permission,
} from '@nestjs-fastify-nx/shared';
import { createBetterAuth, type BetterAuthInstance } from '@nestjs-fastify-nx/infra/auth/testing';
import { MAX_ROLES_PER_ORGANIZATION } from '../../domain/entities/organization-role.entity';
import { createOrganizationPolicy } from './organization-policy.factory';

const PASSWORD = 'correct-horse-battery-staple';
const ORIGIN = 'http://localhost:3000';
const INVITEE_EMAIL = 'invitee@policy.test';

interface Account {
  userId: string;
  headers: Headers;
}

describe('Better Auth organization role policy (integration)', () => {
  let database: TestDatabase;
  let admin: PrismaService;
  let tenant: PrismaService;
  let cleaner: DatabaseCleaner;
  let auth: BetterAuthInstance;
  let organizationId: string;
  let owner: Account;
  const send = vi.fn();

  async function signUp(email: string): Promise<Account> {
    const { headers, response } = await auth.api.signUpEmail({
      body: { email, password: PASSWORD, name: email },
      returnHeaders: true,
    });
    const cookie = headers
      .getSetCookie()
      .map((entry) => entry.split(';')[0])
      .join('; ');
    const { id: userId } = response.user;
    await admin.db.orm.public.User.where({ id: userId }).updateFirst({ emailVerified: true });
    return { userId, headers: new Headers({ cookie }) };
  }

  async function defineRole(role: string, permissions: readonly Permission[]): Promise<void> {
    await admin.db.orm.public.OrganizationRole.create({
      organizationId,
      role,
      permission: JSON.stringify(groupPermissionsByResource(permissions)),
    });
  }

  async function join(email: string, role: string): Promise<Account & { memberId: string }> {
    const account = await signUp(email);
    const member = await admin.db.orm.public.Member.create({
      organizationId,
      userId: account.userId,
      role,
    });
    return { ...account, memberId: member.id };
  }

  function invite(actor: Account, role: string, teamId?: string | string[]) {
    return auth.api.createInvitation({
      headers: actor.headers,
      body: { email: INVITEE_EMAIL, role, organizationId, teamId },
    });
  }

  function resendInvitation(actor: Account, role: string) {
    return auth.api.createInvitation({
      headers: actor.headers,
      body: { email: INVITEE_EMAIL, role, organizationId, resend: true },
    });
  }

  function pendingInvitations() {
    return admin.db.orm.public.Invitation.where({ organizationId, status: 'pending' }).all();
  }

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    process.env['DATABASE_URL'] = database.url;
    admin = new PrismaService();
    await admin.onModuleInit();
    cleaner = new DatabaseCleaner(database.url);

    process.env['DATABASE_URL'] = apiRoleUrl(database.url);
    tenant = new PrismaService();
    await tenant.onModuleInit();
    auth = createBetterAuth(
      tenant.db,
      { send },
      { translate: (key: string) => key } as unknown as I18nService,
      {
        session: {
          resolveOrganizationId: async (userId) => {
            const personal = await admin.db.orm.public.Organization.create({
              name: 'Personal',
              slug: `personal-${userId}`,
            });
            return personal.id;
          },
        },
        organization: createOrganizationPolicy,
      },
    );
  }, 120_000);

  afterAll(async () => {
    await tenant?.onApplicationShutdown();
    await admin?.onApplicationShutdown();
    await database?.drop();
  });

  beforeEach(async () => {
    await cleaner.truncateAll();
    owner = await signUp('owner@policy.test');
    const organization = await auth.api.createOrganization({
      headers: owner.headers,
      body: { name: 'Policy', slug: 'policy' },
    });
    organizationId = organization.id;
    send.mockReset().mockResolvedValue(undefined);
  });

  describe('catalog permissions of a custom role', () => {
    it('lets member:invite create an invitation', async () => {
      await defineRole('recruiter', [PERMISSIONS.MEMBER_INVITE, PERMISSIONS.AUDIT_LOG_READ]);
      await defineRole('auditor', [PERMISSIONS.AUDIT_LOG_READ]);
      const recruiter = await join('recruiter@policy.test', 'recruiter');

      await invite(recruiter, 'auditor');

      expect(await pendingInvitations()).toHaveLength(1);
    });

    it('lets member:remove remove a member', async () => {
      await defineRole('offboarder', [PERMISSIONS.MEMBER_REMOVE]);
      const offboarder = await join('offboarder@policy.test', 'offboarder');
      const leaver = await join('leaver@policy.test', 'offboarder');

      await auth.api.removeMember({
        headers: offboarder.headers,
        body: { memberIdOrEmail: leaver.memberId, organizationId },
      });

      expect(
        (
          await admin.db.orm.public.Member.where({ id: leaver.memberId }).aggregate((rows) => ({
            total: rows.count(),
          }))
        ).total,
      ).toBe(0);
    });

    it('refuses both actions to a custom role without the permissions', async () => {
      await defineRole('auditor', [PERMISSIONS.AUDIT_LOG_READ]);
      const auditor = await join('auditor@policy.test', 'auditor');
      const colleague = await join('colleague@policy.test', 'auditor');

      await expect(invite(auditor, 'auditor')).rejects.toMatchObject({ statusCode: 403 });
      await expect(
        auth.api.removeMember({
          headers: auditor.headers,
          body: { memberIdOrEmail: colleague.memberId, organizationId },
        }),
      ).rejects.toMatchObject({ statusCode: 401 });
    });
  });

  describe('reads of an organization', () => {
    async function read(actor: Account, path: string, query: Record<string, string> = {}) {
      const response = await auth.handler(
        new Request(`${ORIGIN}/api/auth/organization/${path}?${new URLSearchParams(query)}`, {
          headers: actor.headers,
        }),
      );
      return { status: response.status, body: (await response.json()) as unknown };
    }

    it.each([
      { path: 'get-organization', missing: PERMISSIONS.ORGANIZATION_READ },
      { path: 'get-full-organization', missing: PERMISSIONS.TEAM_READ },
      { path: 'list-members', missing: PERMISSIONS.MEMBER_READ },
      { path: 'list-teams', missing: PERMISSIONS.TEAM_READ },
    ])('refuses $path to a role without $missing', async ({ path, missing }) => {
      const reads = [PERMISSIONS.ORGANIZATION_READ, PERMISSIONS.MEMBER_READ, PERMISSIONS.TEAM_READ];
      await defineRole('complete', reads);
      await defineRole(
        'partial',
        reads.filter((permission) => permission !== missing),
      );
      const complete = await join('complete@policy.test', 'complete');
      const partial = await join('partial@policy.test', 'partial');

      expect(await read(complete, path, { organizationId })).toMatchObject({ status: 200 });
      expect(await read(partial, path, { organizationId })).toMatchObject({
        status: 403,
        body: { code: ERROR_CODES.FORBIDDEN },
      });
    });

    it('refuses the role of another member to a role without member:read', async () => {
      await defineRole('auditor', [PERMISSIONS.AUDIT_LOG_READ]);
      const auditor = await join('auditor@policy.test', 'auditor');
      const path = 'get-active-member-role';

      expect(await read(auditor, path, { organizationId })).toMatchObject({ status: 200 });
      expect(await read(auditor, path, { organizationId, userId: owner.userId })).toMatchObject({
        status: 403,
      });
    });

    it('checks the organization that the endpoint reads, not another one that the request names', async () => {
      await defineRole('auditor', [PERMISSIONS.AUDIT_LOG_READ]);
      const auditor = await join('auditor@policy.test', 'auditor');
      await auth.api.createOrganization({
        headers: auditor.headers,
        body: { name: 'Own', slug: 'own' },
      });

      expect(
        await read(auditor, 'list-teams', { organizationId, organizationSlug: 'own' }),
      ).toMatchObject({ status: 403 });
    });

    it('keeps the active organization of a caller who names an organization of others', async () => {
      const outsider = await signUp('outsider@policy.test');
      const session = admin.db.orm.public.Session.where({ userId: outsider.userId });
      const before = await session.firstOrThrow();

      expect(await read(outsider, 'get-organization', { organizationId })).toMatchObject({
        status: 403,
      });

      const after = await session.firstOrThrow();
      expect(before.activeOrganizationId).not.toBeNull();
      expect(after.activeOrganizationId).toBe(before.activeOrganizationId);
    });
  });

  describe('roles above the grants of the actor', () => {
    const exceedsGrant = {
      statusCode: 403,
      body: { code: ERROR_CODES.ORGANIZATION_ROLE_EXCEEDS_GRANT },
    };

    it('refuses an invitation to a role that the inviter could not grant', async () => {
      await defineRole('recruiter', [PERMISSIONS.MEMBER_INVITE]);
      const recruiter = await join('recruiter@policy.test', 'recruiter');

      await expect(invite(recruiter, SYSTEM_ROLES.ADMIN)).rejects.toMatchObject(exceedsGrant);
      expect(await pendingInvitations()).toHaveLength(0);
    });

    it('accepts an invitation from a member who is still in the organization', async () => {
      const invitation = await invite(owner, SYSTEM_ROLES.MEMBER);
      const invitee = await signUp(INVITEE_EMAIL);

      await expect(
        auth.api.acceptInvitation({
          headers: invitee.headers,
          body: { invitationId: invitation.id },
        }),
      ).resolves.toBeDefined();
    });

    it('keeps a resent invitation usable after its first inviter left the organization', async () => {
      const first = await join('first@policy.test', SYSTEM_ROLES.ADMIN);
      await invite(first, SYSTEM_ROLES.MEMBER);
      await admin.db.orm.public.Member.where({
        organizationId,
        userId: first.userId,
      }).deleteAndCount();
      const invitation = await resendInvitation(owner, SYSTEM_ROLES.MEMBER);
      const invitee = await signUp(INVITEE_EMAIL);

      await expect(
        auth.api.acceptInvitation({
          headers: invitee.headers,
          body: { invitationId: invitation.id },
        }),
      ).resolves.toBeDefined();
    });

    it('refuses a role whose statements exist only in Better Auth', async () => {
      await defineRole('recruiter', [PERMISSIONS.MEMBER_INVITE]);
      await admin.db.orm.public.OrganizationRole.create({
        organizationId,
        role: 'role-admin',
        permission: '{"ac":["create","update"]}',
      });
      const recruiter = await join('recruiter@policy.test', 'recruiter');

      await expect(invite(recruiter, 'role-admin')).rejects.toMatchObject(exceedsGrant);
    });

    it('refuses a member who raises the own role with member:update', async () => {
      await defineRole('manager', [PERMISSIONS.MEMBER_UPDATE]);
      const manager = await join('manager@policy.test', 'manager');

      await expect(
        auth.api.updateMemberRole({
          headers: manager.headers,
          body: { memberId: manager.memberId, role: SYSTEM_ROLES.ADMIN, organizationId },
        }),
      ).rejects.toMatchObject(exceedsGrant);
      const member = await admin.db.orm.public.Member.where({
        id: manager.memberId,
      }).firstOrThrow();
      expect(member.role).toBe('manager');
    });

    it('lets an administrator invite another administrator', async () => {
      const administrator = await join('administrator@policy.test', SYSTEM_ROLES.ADMIN);

      await invite(administrator, SYSTEM_ROLES.ADMIN);

      expect(await pendingInvitations()).toHaveLength(1);
    });
  });

  describe('a stored role above the grants of the actor', () => {
    const exceedsGrant = {
      statusCode: 403,
      body: { code: ERROR_CODES.ORGANIZATION_ROLE_EXCEEDS_GRANT },
    };
    const auditorStatements = groupPermissionsByResource([PERMISSIONS.AUDIT_LOG_READ]);
    let actor: Account;

    const storedRole = (role: string) =>
      admin.db.orm.public.OrganizationRole.where({ organizationId, role });
    const deleteRole = (roleName: string) =>
      auth.api.deleteOrgRole({ headers: actor.headers, body: { roleName, organizationId } });
    const weaken = (roleName: string) =>
      auth.api.updateOrgRole({
        headers: actor.headers,
        body: { roleName, organizationId, data: { permission: auditorStatements } },
      });

    beforeEach(async () => {
      await admin.db.orm.public.OrganizationRole.create({
        organizationId,
        role: 'role-keeper',
        permission: JSON.stringify({ ...auditorStatements, ac: ['read', 'update', 'delete'] }),
      });
      actor = await join('keeper@policy.test', 'role-keeper');
      await defineRole('remover', [PERMISSIONS.AUDIT_LOG_READ, PERMISSIONS.MEMBER_REMOVE]);
    });

    it.each([
      { change: 'deleted', run: () => deleteRole('remover') },
      { change: 'given fewer permissions', run: () => weaken('remover') },
      {
        change: 'given fewer permissions by its id',
        run: async () => {
          const { id: roleId } = await storedRole('remover').firstOrThrow();
          return auth.api.updateOrgRole({
            headers: actor.headers,
            body: { roleId, organizationId, data: { permission: auditorStatements } },
          });
        },
      },
      {
        change: 'renamed',
        run: () =>
          auth.api.updateOrgRole({
            headers: actor.headers,
            body: { roleName: 'remover', organizationId, data: { roleName: 'helper' } },
          }),
      },
    ])('cannot be $change', async ({ run }) => {
      const before = await storedRole('remover').firstOrThrow();

      await expect(run()).rejects.toMatchObject(exceedsGrant);
      expect(await storedRole('remover').first()).toEqual(before);
    });

    it('does not stop a change of a role within the grants', async () => {
      await defineRole('auditor', [PERMISSIONS.AUDIT_LOG_READ]);

      await weaken('auditor');
      await deleteRole('auditor');

      expect(await storedRole('auditor').first()).toBeNull();
    });

    it.each([
      { change: 'deletion', run: deleteRole },
      { change: 'change', run: weaken },
    ])('counts with the permissions that commit during a $change', async ({ run }) => {
      await defineRole('auditor', [PERMISSIONS.AUDIT_LOG_READ]);
      const permission = JSON.stringify(groupPermissionsByResource([PERMISSIONS.MEMBER_REMOVE]));

      const { outcome } = await admin.transaction(async (tx) => {
        await tx.orm.public.OrganizationRole.where({ organizationId, role: 'auditor' }).updateFirst(
          { permission },
        );
        return withDatabase(database.url, (db) => startBehindLock(db, () => run('auditor')));
      });

      await expect(outcome).rejects.toMatchObject(exceedsGrant);
      expect(await storedRole('auditor').first()).toMatchObject({ permission });
    });
  });

  describe('input that the policy cannot resolve', () => {
    it('answers 400 to an invitation request without a body', async () => {
      const headers = new Headers(owner.headers);
      headers.set('origin', ORIGIN);

      const response = await auth.handler(
        new Request(`${ORIGIN}/api/auth/organization/invite-member`, { method: 'POST', headers }),
      );

      expect(response.status).toBe(400);
    });

    it.each(['not-a-uuid', 'policy'])('invites nobody to the organization id %s', async (id) => {
      await expect(
        auth.api.createInvitation({
          headers: owner.headers,
          body: { email: INVITEE_EMAIL, role: SYSTEM_ROLES.MEMBER, organizationId: id },
        }),
      ).rejects.toThrow();
      expect(
        (await admin.db.orm.public.Invitation.aggregate((rows) => ({ total: rows.count() }))).total,
      ).toBe(0);
    });

    it('invites nobody to a role that the organization does not define', async () => {
      await expect(invite(owner, 'ghost')).rejects.toMatchObject({ statusCode: 400 });
      expect(await pendingInvitations()).toHaveLength(0);
    });

    it('invites nobody to a role whose permissions cannot be parsed', async () => {
      const administrator = await join('administrator@policy.test', SYSTEM_ROLES.ADMIN);
      await admin.db.orm.public.OrganizationRole.create({
        organizationId,
        role: 'broken',
        permission: '{not json',
      });

      await expect(invite(administrator, 'broken')).rejects.toThrow();
      expect(await pendingInvitations()).toHaveLength(0);
    });
  });

  describe('pending invitations', () => {
    it('keeps the team of the previous invitation when it is resent without a team', async () => {
      const team = await admin.db.orm.public.Team.create({ name: 'Alpha', organizationId });
      await invite(owner, SYSTEM_ROLES.MEMBER, team.id);

      await resendInvitation(owner, SYSTEM_ROLES.MEMBER);

      expect(await pendingInvitations()).toMatchObject([{ teamId: team.id }]);
    });

    it('keeps the previous invitation when a new one names several teams', async () => {
      const previous = await invite(owner, SYSTEM_ROLES.MEMBER);
      const teams = await Promise.all(
        ['Alpha', 'Beta'].map((name) => admin.db.orm.public.Team.create({ name, organizationId })),
      );
      send.mockClear();

      await expect(
        invite(
          owner,
          SYSTEM_ROLES.MEMBER,
          teams.map(({ id }) => id),
        ),
      ).rejects.toMatchObject({
        statusCode: 422,
        body: { code: ERROR_CODES.INVITATION_SINGLE_TEAM_ONLY },
      });

      expect((await pendingInvitations()).map(({ id }) => id)).toEqual([previous.id]);
      expect(send).not.toHaveBeenCalled();
    });

    it('keeps the previous invitation when the new one names an unknown team', async () => {
      const previous = await invite(owner, SYSTEM_ROLES.MEMBER);

      await expect(
        invite(owner, SYSTEM_ROLES.MEMBER, '01900000-0000-7000-8000-00000000dead'),
      ).rejects.toMatchObject({ statusCode: 400 });

      expect((await pendingInvitations()).map(({ id }) => id)).toEqual([previous.id]);
    });

    it('leaves one pending invitation when requests for one address race', async () => {
      await Promise.all(Array.from({ length: 6 }, () => invite(owner, SYSTEM_ROLES.MEMBER)));

      expect(await pendingInvitations()).toHaveLength(1);
    });

    it('sends the email only after the invitation is committed', async () => {
      const visible: number[] = [];
      send.mockImplementation(async () => {
        visible.push((await pendingInvitations()).length);
      });

      await invite(owner, SYSTEM_ROLES.MEMBER);

      expect(visible).toEqual([1]);
    });
  });

  describe('a role that a pending invitation names', () => {
    const roleInUse = { statusCode: 409, body: { code: ERROR_CODES.ORGANIZATION_ROLE_IN_USE } };

    beforeEach(async () => {
      await defineRole('auditor', [PERMISSIONS.AUDIT_LOG_READ]);
      await invite(owner, `${SYSTEM_ROLES.MEMBER},auditor`);
    });

    function deleteAuditor() {
      return auth.api.deleteOrgRole({
        headers: owner.headers,
        body: { roleName: 'auditor', organizationId },
      });
    }

    it('cannot be deleted', async () => {
      await expect(deleteAuditor()).rejects.toMatchObject(roleInUse);
      expect(
        (
          await admin.db.orm.public.OrganizationRole.where({ organizationId }).aggregate(
            (rows) => ({ total: rows.count() }),
          )
        ).total,
      ).toBe(1);
    });

    it('cannot be deleted by an id in capital letters', async () => {
      const { id } = await admin.db.orm.public.OrganizationRole.where({
        organizationId,
        role: 'auditor',
      }).firstOrThrow();

      await expect(
        auth.api.deleteOrgRole({
          headers: owner.headers,
          body: { roleId: id.toUpperCase(), organizationId },
        }),
      ).rejects.toMatchObject(roleInUse);
    });

    it('does not block the deletion of another role that the request names', async () => {
      const { id } = await admin.db.orm.public.OrganizationRole.where({
        organizationId,
        role: 'auditor',
      }).firstOrThrow();
      await defineRole('unused', [PERMISSIONS.AUDIT_LOG_READ]);
      const body = { roleName: 'unused', roleId: id, organizationId };

      await auth.api.deleteOrgRole({ headers: owner.headers, body });

      const remaining = await admin.db.orm.public.OrganizationRole.where({ organizationId }).all();
      expect(remaining.map(({ role }) => role)).toEqual(['auditor']);
    });

    it('cannot be renamed', async () => {
      await expect(
        auth.api.updateOrgRole({
          headers: owner.headers,
          body: { roleName: 'auditor', organizationId, data: { roleName: 'reviewer' } },
        }),
      ).rejects.toMatchObject(roleInUse);
    });

    it('survives a deletion that races a new invitation', async () => {
      await admin.db.orm.public.Invitation.where({ organizationId }).deleteAndCount();

      await Promise.allSettled([deleteAuditor(), invite(owner, 'auditor'), deleteAuditor()]);

      const defined = (
        await admin.db.orm.public.OrganizationRole.where({ organizationId }).aggregate((rows) => ({
          total: rows.count(),
        }))
      ).total;
      expect((await pendingInvitations()).length).toBeLessThanOrEqual(defined);
    });

    it('can be deleted after the invitation expired', async () => {
      await admin.db.orm.public.Invitation.where(all()).updateAndCount({
        expiresAt: new Date(Date.now() - 1_000),
      });

      await deleteAuditor();

      expect(
        (
          await admin.db.orm.public.OrganizationRole.where({ organizationId }).aggregate(
            (rows) => ({ total: rows.count() }),
          )
        ).total,
      ).toBe(0);
    });
  });

  describe('concurrent role creation', () => {
    function createRole(role: string): Promise<Response> {
      const headers = new Headers(owner.headers);
      headers.set('content-type', 'application/json');
      headers.set('origin', ORIGIN);
      const permission = groupPermissionsByResource([PERMISSIONS.AUDIT_LOG_READ]);
      return auth.handler(
        new Request(`${ORIGIN}/api/auth/organization/create-role`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ role, permission, organizationId }),
        }),
      );
    }

    it('refuses the second of two requests with the same name', async () => {
      const responses = await Promise.all([createRole('sales'), createRole('sales')]);

      expect(responses.map(({ status }) => status).sort()).toEqual([200, 400]);
    });

    it('lets one of two concurrent requests take the last place', async () => {
      await admin.db.orm.public.OrganizationRole.createAll(
        Array.from({ length: MAX_ROLES_PER_ORGANIZATION - 1 }, (_, index) => ({
          organizationId,
          role: `filler-${index}`,
          permission: '{}',
        })),
      );

      const responses = await Promise.all([createRole('sales'), createRole('support')]);

      expect(responses.map(({ status }) => status).sort()).toEqual([200, 409]);
      const refused = responses.find(({ status }) => status === 409);
      expect(await refused?.json()).toMatchObject({
        code: ERROR_CODES.ORGANIZATION_ROLE_LIMIT_REACHED,
      });
      expect(
        (
          await admin.db.orm.public.OrganizationRole.where({ organizationId }).aggregate(
            (rows) => ({ total: rows.count() }),
          )
        ).total,
      ).toBe(MAX_ROLES_PER_ORGANIZATION);
    });
  });
});
