import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { I18nService } from 'nestjs-i18n';
import {
  createMigratedTestDatabase,
  DatabaseCleaner,
  untilLockWaits,
  withDatabase,
  apiRoleUrl,
} from '@nestjs-fastify-nx/testing';
import type { TestDatabase } from '@nestjs-fastify-nx/testing';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import { ERROR_CODES } from '@nestjs-fastify-nx/contracts';
import { SYSTEM_ROLES, groupPermissionsByResource } from '@nestjs-fastify-nx/shared';
import type { OrganizationPolicy } from '@nestjs-fastify-nx/infra/auth';
import { createBetterAuth, type BetterAuthInstance } from '@nestjs-fastify-nx/infra/auth/testing';
import { createOrganizationPolicy } from './organization-policy.factory';

const PASSWORD = 'correct-horse-battery-staple';
const ANALYST_ROLE = 'analyst';
const INVITEE_EMAIL = 'invitee@roles.test';

const ownershipRejection = {
  kind: 'conflict',
  code: ERROR_CODES.ORGANIZATION_OWNER_REQUIRED,
  message:
    'Transfer ownership of every organization that still has other members before deleting this account',
};

const undefinedRoleRejection = {
  statusCode: 404,
  body: {
    code: ERROR_CODES.ORGANIZATION_ROLE_NOT_FOUND,
    message: 'A role in this membership is no longer defined in the organization',
  },
};

describe('Better Auth member role guard (integration)', () => {
  let database: TestDatabase;
  let admin: PrismaService;
  let tenant: PrismaService;
  let cleaner: DatabaseCleaner;
  let auth: BetterAuthInstance;
  let policy: OrganizationPolicy;

  async function signUp(email: string): Promise<{ userId: string; headers: Headers }> {
    const { headers, response } = await auth.api.signUpEmail({
      body: { email, password: PASSWORD, name: email },
      returnHeaders: true,
    });
    const cookie = headers
      .getSetCookie()
      .map((entry) => entry.split(';')[0])
      .join('; ');
    return { userId: response.user.id, headers: new Headers({ cookie }) };
  }

  async function signUpVerified(email: string): Promise<{ userId: string; headers: Headers }> {
    const account = await signUp(email);
    await admin.db.orm.public.User.where({ id: account.userId }).updateFirst({
      emailVerified: true,
    });
    return account;
  }

  async function createPersonalOrganization(userId: string): Promise<string> {
    const personal = await admin.db.orm.public.Organization.create({
      name: 'Personal',
      slug: `personal-${userId}`,
    });
    return personal.id;
  }

  async function defineAnalystRole(organizationId: string): Promise<void> {
    await admin.db.orm.public.OrganizationRole.create({
      organizationId,
      role: ANALYST_ROLE,
      permission: JSON.stringify(groupPermissionsByResource(['audit_log:read'])),
    });
  }

  async function memberRole(organizationId: string, userId: string): Promise<string | undefined> {
    const member = await admin.db.orm.public.Member.where({ organizationId, userId })
      .select('role')
      .first();
    return member?.role;
  }

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    const adminUrl = database.url;

    process.env['DATABASE_URL'] = adminUrl;
    admin = new PrismaService();
    await admin.onModuleInit();
    cleaner = new DatabaseCleaner(database.url);

    process.env['DATABASE_URL'] = apiRoleUrl(adminUrl);
    tenant = new PrismaService();
    await tenant.onModuleInit();
    auth = createBetterAuth(tenant.db, { send: () => Promise.resolve() }, {} as I18nService, {
      session: { resolveOrganizationId: createPersonalOrganization },
      organization: createOrganizationPolicy,
    });
    policy = createOrganizationPolicy(tenant.db);
  }, 120_000);

  afterAll(async () => {
    await tenant?.onApplicationShutdown();
    await admin?.onApplicationShutdown();
    await database?.drop();
  });

  let organizationId: string;
  let owner: { userId: string; headers: Headers };

  beforeEach(async () => {
    await cleaner.truncateAll();
    owner = await signUpVerified('owner@roles.test');
    const organization = await auth.api.createOrganization({
      headers: owner.headers,
      body: { name: 'Roles', slug: 'roles' },
    });
    organizationId = organization.id;
    await defineAnalystRole(organizationId);
  });

  async function inviteAnalyst(): Promise<string> {
    const invitation = await auth.api.createInvitation({
      headers: owner.headers,
      body: { email: INVITEE_EMAIL, role: ANALYST_ROLE, organizationId },
    });
    return invitation.id;
  }

  it('accepts an invitation whose custom role still exists', async () => {
    const invitationId = await inviteAnalyst();
    const invitee = await signUpVerified(INVITEE_EMAIL);

    await auth.api.acceptInvitation({ headers: invitee.headers, body: { invitationId } });

    expect(await memberRole(organizationId, invitee.userId)).toBe(ANALYST_ROLE);
  });

  it('refuses an invitation whose custom role was deleted after it was sent', async () => {
    const invitationId = await inviteAnalyst();
    await admin.db.orm.public.OrganizationRole.where({
      organizationId,
      role: ANALYST_ROLE,
    }).deleteAndCount();
    const invitee = await signUpVerified(INVITEE_EMAIL);

    await expect(
      auth.api.acceptInvitation({ headers: invitee.headers, body: { invitationId } }),
    ).rejects.toMatchObject(undefinedRoleRejection);
    expect(await memberRole(organizationId, invitee.userId)).toBeUndefined();
  });

  it.each([
    {
      change: 'left the organization',
      apply: (userId: string) => admin.db.orm.public.Member.where({ userId }).deleteAndCount(),
    },
    {
      change: 'lost the permissions of the role',
      apply: (userId: string) =>
        admin.db.orm.public.Member.where({ userId }).updateAndCount({ role: SYSTEM_ROLES.MEMBER }),
    },
    {
      change: 'was banned',
      apply: (userId: string) =>
        admin.db.orm.public.User.where({ id: userId }).updateFirst({ status: 'BANNED' }),
    },
  ])('refuses an invitation from a person who $change', async ({ apply }) => {
    const inviter = await signUpVerified('inviter@roles.test');
    await admin.db.orm.public.Member.create({
      organizationId,
      userId: inviter.userId,
      role: SYSTEM_ROLES.ADMIN,
    });
    const invitation = await auth.api.createInvitation({
      headers: inviter.headers,
      body: { email: INVITEE_EMAIL, role: SYSTEM_ROLES.ADMIN, organizationId },
    });
    const invitee = await signUpVerified(INVITEE_EMAIL);
    await apply(inviter.userId);

    await expect(
      auth.api.acceptInvitation({
        headers: invitee.headers,
        body: { invitationId: invitation.id },
      }),
    ).rejects.toMatchObject({
      statusCode: 403,
      body: { code: ERROR_CODES.INVITATION_NOT_GRANTABLE },
    });
    expect(await memberRole(organizationId, invitee.userId)).toBeUndefined();
  });

  it('refuses to give a member a custom role the organization does not define', async () => {
    const colleague = await signUp('colleague@roles.test');
    const member = await admin.db.orm.public.Member.create({
      organizationId,
      userId: colleague.userId,
      role: SYSTEM_ROLES.MEMBER,
    });

    await expect(
      auth.api.updateMemberRole({
        headers: owner.headers,
        body: { memberId: member.id, role: 'ghost', organizationId },
      }),
    ).rejects.toMatchObject({ statusCode: 400 });
    expect(await memberRole(organizationId, colleague.userId)).toBe(SYSTEM_ROLES.MEMBER);
  });

  it('gives a member a custom role the organization defines', async () => {
    const colleague = await signUp('colleague@roles.test');
    const member = await admin.db.orm.public.Member.create({
      organizationId,
      userId: colleague.userId,
      role: SYSTEM_ROLES.MEMBER,
    });

    await auth.api.updateMemberRole({
      headers: owner.headers,
      body: { memberId: member.id, role: [SYSTEM_ROLES.MEMBER, ANALYST_ROLE], organizationId },
    });

    expect(await memberRole(organizationId, colleague.userId)).toBe(
      `${SYSTEM_ROLES.MEMBER},${ANALYST_ROLE}`,
    );
  });

  describe('two owners without other members', () => {
    const SECOND_OWNER_EMAIL = 'second-owner@roles.test';

    async function overlap(start: () => Promise<unknown>[]) {
      const { outcomes } = await admin.transaction(async (tx) => {
        await tx.orm.public.Member.where({ organizationId }).forUpdate().all();
        const requests = start();
        const settled = Promise.allSettled(requests);
        await withDatabase(database.url, (db) => untilLockWaits(db, requests.length));
        return { outcomes: settled };
      });
      return outcomes;
    }

    const leave = ({ headers }: { headers: Headers }, id = organizationId) =>
      auth.api.leaveOrganization({ headers, body: { organizationId: id } });
    const remove = ({ headers }: { headers: Headers }, memberIdOrEmail: string) =>
      auth.api.removeMember({ headers, body: { organizationId, memberIdOrEmail } });

    it.each([
      {
        departure: 'both leave',
        start: (second: { headers: Headers }) => [leave(owner), leave(second)],
      },
      {
        departure: 'both leave, one with an id in capital letters,',
        start: (second: { headers: Headers }) => [
          leave(owner),
          leave(second, organizationId.toUpperCase()),
        ],
      },
      {
        departure: 'each removes the other',
        start: (second: { headers: Headers }) => [
          remove(owner, SECOND_OWNER_EMAIL),
          remove(second, 'owner@roles.test'),
        ],
      },
    ])('keeps one of them when $departure at the same time', async ({ start }) => {
      const second = await signUp(SECOND_OWNER_EMAIL);
      await admin.db.orm.public.Member.create({
        organizationId,
        userId: second.userId,
        role: SYSTEM_ROLES.OWNER,
      });

      const outcomes = await overlap(() => start(second));

      expect(outcomes.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
      expect(outcomes.find(({ status }) => status === 'rejected')).toMatchObject({
        reason: { statusCode: 400 },
      });
      expect(
        (
          await admin.db.orm.public.Member.where({ organizationId }).aggregate((rows) => ({
            total: rows.count(),
          }))
        ).total,
      ).toBe(1);
    });
  });

  describe('account deletion', () => {
    it('refuses while the account is the only owner of an organization with other members', async () => {
      const colleague = await signUp('colleague@roles.test');
      await admin.db.orm.public.Member.create({
        organizationId,
        userId: colleague.userId,
        role: SYSTEM_ROLES.ADMIN,
      });

      await expect(policy.assertCanDeleteAccount(owner.userId)).rejects.toMatchObject(
        ownershipRejection,
      );
    });

    it('allows it once another member owns the organization', async () => {
      const colleague = await signUp('colleague@roles.test');
      await admin.db.orm.public.Member.create({
        organizationId,
        userId: colleague.userId,
        role: `${SYSTEM_ROLES.ADMIN}, ${SYSTEM_ROLES.OWNER}`,
      });

      await expect(policy.assertCanDeleteAccount(owner.userId)).resolves.toBeUndefined();
    });

    it('keeps every membership when releasing them would leave members without an owner', async () => {
      const colleague = await signUp('colleague@roles.test');
      await admin.db.orm.public.Member.create({
        organizationId,
        userId: colleague.userId,
        role: SYSTEM_ROLES.ADMIN,
      });
      const memberships = (
        await admin.db.orm.public.Member.where({ userId: owner.userId }).aggregate((rows) => ({
          total: rows.count(),
        }))
      ).total;

      await expect(policy.releaseMemberships(owner.userId)).rejects.toMatchObject(
        ownershipRejection,
      );
      expect(
        (
          await admin.db.orm.public.Member.where({ userId: owner.userId }).aggregate((rows) => ({
            total: rows.count(),
          }))
        ).total,
      ).toBe(memberships);
    });

    it('releases the memberships of an account that strands nobody', async () => {
      await policy.releaseMemberships(owner.userId);

      expect(
        (
          await admin.db.orm.public.Member.where({ userId: owner.userId }).aggregate((rows) => ({
            total: rows.count(),
          }))
        ).total,
      ).toBe(0);
    });

    it('allows it for the only member of an organization and for a member who owns nothing', async () => {
      const colleague = await signUp('colleague@roles.test');

      await expect(policy.assertCanDeleteAccount(owner.userId)).resolves.toBeUndefined();
      await expect(policy.assertCanDeleteAccount(colleague.userId)).resolves.toBeUndefined();
    });
  });
});
