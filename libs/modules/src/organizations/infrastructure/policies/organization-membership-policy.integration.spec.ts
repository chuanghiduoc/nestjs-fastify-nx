import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { I18nService } from 'nestjs-i18n';
import {
  createMigratedTestDatabase,
  DatabaseCleaner,
  startBehindLock,
  untilLockWaits,
  withDatabase,
  apiRoleUrl,
} from '@nestjs-fastify-nx/testing';
import type { TestDatabase } from '@nestjs-fastify-nx/testing';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import { ERROR_CODES } from '@nestjs-fastify-nx/contracts';
import {
  PERMISSIONS,
  SYSTEM_ROLES,
  generateId,
  groupPermissionsByResource,
  type Permission,
} from '@nestjs-fastify-nx/shared';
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

  describe('a member who is not the caller', () => {
    const MODERATOR_ROLE = 'moderator';
    const MODERATOR_PERMISSIONS = [
      PERMISSIONS.MEMBER_READ,
      PERMISSIONS.MEMBER_REMOVE,
      PERMISSIONS.MEMBER_UPDATE,
      PERMISSIONS.AUDIT_LOG_READ,
    ];
    const TARGET_EMAIL = 'target@roles.test';
    const exceedsGrant = {
      statusCode: 403,
      body: {
        code: ERROR_CODES.ORGANIZATION_ROLE_EXCEEDS_GRANT,
        message: 'The member has a permission that you do not hold',
      },
    };

    interface Colleague {
      readonly userId: string;
      readonly headers: Headers;
      readonly memberId: string;
    }

    let moderator: Colleague;

    async function join(
      email: string,
      role: string,
      organization = organizationId,
    ): Promise<Colleague> {
      const account = await signUp(email);
      const { id } = await admin.db.orm.public.Member.create({
        organizationId: organization,
        userId: account.userId,
        role,
      });
      return { ...account, memberId: id };
    }

    async function defineRole(role: string, permissions: readonly Permission[]): Promise<void> {
      await admin.db.orm.public.OrganizationRole.create({
        organizationId,
        role,
        permission: JSON.stringify(groupPermissionsByResource(permissions)),
      });
    }

    const remove = ({ headers }: { headers: Headers }, memberIdOrEmail: string) =>
      auth.api.removeMember({ headers, body: { memberIdOrEmail, organizationId } });

    const assign = ({ headers }: { headers: Headers }, memberId: string, role: string) =>
      auth.api.updateMemberRole({ headers, body: { memberId, role, organizationId } });

    beforeEach(async () => {
      await defineRole(MODERATOR_ROLE, MODERATOR_PERMISSIONS);
      moderator = await join('moderator@roles.test', MODERATOR_ROLE);
    });

    it.each([
      { path: 'the id', referenceOf: ({ memberId }: Colleague) => memberId },
      {
        path: 'the id in capital letters',
        referenceOf: ({ memberId }: Colleague) => memberId.toUpperCase(),
      },
      { path: 'the email', referenceOf: () => TARGET_EMAIL },
      { path: 'the email in capital letters', referenceOf: () => TARGET_EMAIL.toUpperCase() },
    ])('cannot be removed by $path when they hold more', async ({ referenceOf }) => {
      const target = await join(TARGET_EMAIL, SYSTEM_ROLES.ADMIN);

      await expect(remove(moderator, referenceOf(target))).rejects.toMatchObject(exceedsGrant);
      expect(await memberRole(organizationId, target.userId)).toBe(SYSTEM_ROLES.ADMIN);
    });

    it('cannot be demoted when they hold more', async () => {
      const target = await join(TARGET_EMAIL, SYSTEM_ROLES.ADMIN);

      await expect(assign(moderator, target.memberId, ANALYST_ROLE)).rejects.toMatchObject(
        exceedsGrant,
      );
      expect(await memberRole(organizationId, target.userId)).toBe(SYSTEM_ROLES.ADMIN);
    });

    it('counts with all the roles that they have', async () => {
      await defineRole('uploader', [PERMISSIONS.FILE_READ]);
      const role = `${ANALYST_ROLE}, uploader`;
      const target = await join(TARGET_EMAIL, role);

      await expect(remove(moderator, target.memberId)).rejects.toMatchObject(exceedsGrant);
      await expect(assign(moderator, target.memberId, ANALYST_ROLE)).rejects.toMatchObject(
        exceedsGrant,
      );
      expect(await memberRole(organizationId, target.userId)).toBe(role);
    });

    it('can be changed and removed when they hold less', async () => {
      const target = await join(TARGET_EMAIL, ANALYST_ROLE);

      await assign(moderator, target.memberId, MODERATOR_ROLE);
      expect(await memberRole(organizationId, target.userId)).toBe(MODERATOR_ROLE);
      await remove(moderator, TARGET_EMAIL);
      expect(await memberRole(organizationId, target.userId)).toBeUndefined();
    });

    it('can be an administrator when the caller is one', async () => {
      const administrator = await join('administrator@roles.test', SYSTEM_ROLES.ADMIN);
      const target = await join(TARGET_EMAIL, SYSTEM_ROLES.ADMIN);
      const other = await join('other@roles.test', SYSTEM_ROLES.ADMIN);

      await remove(administrator, target.memberId);
      await assign(administrator, other.memberId, SYSTEM_ROLES.MEMBER);

      expect(await memberRole(organizationId, target.userId)).toBeUndefined();
      expect(await memberRole(organizationId, other.userId)).toBe(SYSTEM_ROLES.MEMBER);
    });

    it('can have each role when the caller is an owner', async () => {
      const target = await join(TARGET_EMAIL, SYSTEM_ROLES.OWNER);

      await assign(owner, target.memberId, SYSTEM_ROLES.ADMIN);
      await remove(owner, target.memberId);

      expect(await memberRole(organizationId, target.userId)).toBeUndefined();
    });

    it.each<{ change: string; run: (caller: Colleague, target: Colleague) => Promise<unknown> }>([
      { change: 'removed', run: (caller, target) => remove(caller, target.memberId) },
      { change: 'removed by email', run: (caller) => remove(caller, TARGET_EMAIL) },
      {
        change: 'demoted',
        run: (caller, target) => assign(caller, target.memberId, ANALYST_ROLE),
      },
    ])('cannot be $change by a caller who is not a member yet', async ({ run }) => {
      const target = await join(TARGET_EMAIL, SYSTEM_ROLES.ADMIN);
      const other = await createPersonalOrganization('invitee');
      const invitee = await join(INVITEE_EMAIL, SYSTEM_ROLES.OWNER, other);

      await expect(run(invitee, target)).rejects.toMatchObject({
        statusCode: 403,
        body: { code: ERROR_CODES.FORBIDDEN },
      });
      expect(await memberRole(organizationId, target.userId)).toBe(SYSTEM_ROLES.ADMIN);
    });

    it.each([
      { target: 'nobody', reference: () => Promise.resolve(generateId()) },
      { target: 'no address of a user', reference: () => Promise.resolve('nobody@roles.test') },
      {
        target: 'a member of another organization',
        reference: async () => {
          const other = await createPersonalOrganization('other');
          return (await join(TARGET_EMAIL, SYSTEM_ROLES.OWNER, other)).memberId;
        },
      },
    ])('is not found by a removal that names $target', async ({ reference }) => {
      const named = await reference();
      const answer = await remove(owner, named).catch((error: unknown) => error);

      expect(answer).toMatchObject({ statusCode: 400 });
      await expect(remove(moderator, named)).rejects.toMatchObject({
        statusCode: 400,
        body: (answer as { body: object }).body,
      });
    });

    it.each<{ change: string; run: (target: Colleague) => Promise<unknown> }>([
      { change: 'removal', run: (target: Colleague) => remove(moderator, target.memberId) },
      { change: 'removal by email', run: () => remove(moderator, TARGET_EMAIL) },
      {
        change: 'demotion',
        run: (target: Colleague) => assign(moderator, target.memberId, ANALYST_ROLE),
      },
    ])('keeps a promotion that commits during a $change', async ({ run }) => {
      const target = await join(TARGET_EMAIL, ANALYST_ROLE);

      const { outcome } = await admin.transaction(async (tx) => {
        await tx.orm.public.Member.where({ id: target.memberId }).updateFirst({
          role: SYSTEM_ROLES.ADMIN,
        });
        return withDatabase(database.url, (db) => startBehindLock(db, () => run(target)));
      });

      await expect(outcome).rejects.toMatchObject(exceedsGrant);
      expect(await memberRole(organizationId, target.userId)).toBe(SYSTEM_ROLES.ADMIN);
    });

    it.each<{ change: string; run: (target: Colleague) => Promise<unknown> }>([
      { change: 'removal', run: (target: Colleague) => remove(moderator, target.memberId) },
      {
        change: 'demotion',
        run: (target: Colleague) => assign(moderator, target.memberId, 'junior'),
      },
    ])('counts with the role of a caller who is demoted during a $change', async ({ run }) => {
      await defineRole('junior', [PERMISSIONS.MEMBER_REMOVE, PERMISSIONS.MEMBER_UPDATE]);
      const target = await join(TARGET_EMAIL, ANALYST_ROLE);

      const { outcome } = await admin.transaction(async (tx) => {
        const members = tx.orm.public.Member;
        await members.where({ id: moderator.memberId }).updateFirst({ role: 'junior' });
        await members.where({ id: target.memberId }).updateFirst({ role: MODERATOR_ROLE });
        return withDatabase(database.url, (db) => startBehindLock(db, () => run(target)));
      });

      await expect(outcome).rejects.toMatchObject(exceedsGrant);
      expect(await memberRole(organizationId, target.userId)).toBe(MODERATOR_ROLE);
    });
  });

  it('lets a member remove themselves while a promotion of that member commits', async () => {
    await admin.db.orm.public.OrganizationRole.create({
      organizationId,
      role: 'offboarder',
      permission: JSON.stringify(groupPermissionsByResource([PERMISSIONS.MEMBER_REMOVE])),
    });
    const { userId, headers } = await signUp('colleague@roles.test');
    const { id } = await admin.db.orm.public.Member.create({
      organizationId,
      userId,
      role: 'offboarder',
    });

    const { outcome } = await admin.transaction(async (tx) => {
      await tx.orm.public.Member.where({ id }).updateFirst({ role: SYSTEM_ROLES.ADMIN });
      return withDatabase(database.url, (db) =>
        startBehindLock(db, () =>
          auth.api.removeMember({ headers, body: { memberIdOrEmail: id, organizationId } }),
        ),
      );
    });

    await outcome;
    expect(await memberRole(organizationId, userId)).toBeUndefined();
  });

  it('lets a member give up permissions and then remove themselves', async () => {
    const colleague = await signUp('colleague@roles.test');
    const { id } = await admin.db.orm.public.Member.create({
      organizationId,
      userId: colleague.userId,
      role: SYSTEM_ROLES.ADMIN,
    });
    await admin.db.orm.public.OrganizationRole.create({
      organizationId,
      role: 'offboarder',
      permission: JSON.stringify(groupPermissionsByResource([PERMISSIONS.MEMBER_REMOVE])),
    });
    const { headers } = colleague;

    await auth.api.updateMemberRole({
      headers,
      body: { memberId: id, role: 'offboarder', organizationId },
    });
    expect(await memberRole(organizationId, colleague.userId)).toBe('offboarder');
    await auth.api.removeMember({ headers, body: { memberIdOrEmail: id, organizationId } });

    expect(await memberRole(organizationId, colleague.userId)).toBeUndefined();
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
        statusCode: 400,
        start: (second: { headers: Headers }) => [leave(owner), leave(second)],
      },
      {
        departure: 'both leave, one with an id in capital letters,',
        statusCode: 400,
        start: (second: { headers: Headers }) => [
          leave(owner),
          leave(second, organizationId.toUpperCase()),
        ],
      },
      {
        departure: 'each removes the other',
        statusCode: 403,
        start: (second: { headers: Headers }) => [
          remove(owner, SECOND_OWNER_EMAIL),
          remove(second, 'owner@roles.test'),
        ],
      },
    ])('keeps one of them when $departure at the same time', async ({ start, statusCode }) => {
      const second = await signUp(SECOND_OWNER_EMAIL);
      await admin.db.orm.public.Member.create({
        organizationId,
        userId: second.userId,
        role: SYSTEM_ROLES.OWNER,
      });

      const outcomes = await overlap(() => start(second));

      expect(outcomes.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
      expect(outcomes.find(({ status }) => status === 'rejected')).toMatchObject({
        reason: { statusCode },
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
