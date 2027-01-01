import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AuthorizationModule } from '@nestjs-fastify-nx/infra/authorization';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import {
  DOMAIN_EVENTS,
  generateId,
  groupPermissionsByResource,
  PERMISSIONS,
  SYSTEM_ROLE_PERMISSIONS,
  SYSTEM_ROLES,
  type Permission,
} from '@nestjs-fastify-nx/shared';
import { createModuleHarness, type ModuleHarness } from '@nestjs-fastify-nx/testing';
import { UsersModule } from '../users/users.module';
import { CreateOrganizationRoleCommand } from './application/commands/create-organization-role';
import { DeleteOrganizationRoleCommand } from './application/commands/delete-organization-role';
import { UpdateOrganizationRoleCommand } from './application/commands/update-organization-role';
import { ListOrganizationRolesQuery } from './application/queries/list-organization-roles';
import { organizationRoleChangedPayloadSchema } from './contract';
import { MAX_ROLES_PER_ORGANIZATION } from './domain/entities/organization-role.entity';
import { OrganizationsModule } from './organizations.module';
import {
  storeMember,
  ORG,
  ORGANIZATIONS,
  OTHER_ORG,
  OWNER,
  storeOwner,
  WITHOUT_EMAIL_QUEUE,
  type MemberValues,
} from './testing/organization-rows';

const READ_LOGS = [PERMISSIONS.AUDIT_LOG_READ];
const READ_FILES = [PERMISSIONS.FILE_READ];
const MINUTE_MS = 60_000;

const statementsOf = (permissions: readonly Permission[]) =>
  JSON.stringify(groupPermissionsByResource(permissions));

describe('organization roles', () => {
  let harness: ModuleHarness<PrismaService>;

  beforeAll(async () => {
    harness = await createModuleHarness({
      imports: [AuthorizationModule, UsersModule, OrganizationsModule],
      prisma: PrismaService,
      overrides: [WITHOUT_EMAIL_QUEUE],
    });
  });

  afterAll(() => harness?.close());

  beforeEach(async () => {
    await harness.reset();
    await harness.owner.db.orm.public.Organization.createAll(ORGANIZATIONS);
    await storeOwner(harness);
  });

  const seedMember = async (values: MemberValues = {}) =>
    (await storeMember(harness, values)).userId;
  interface RoleRequest {
    readonly permissions?: readonly string[];
    readonly actorUserId?: string;
    readonly organizationId?: string;
  }
  const requestOf = (role: string, request: RoleRequest) => ({
    organizationId: ORG,
    actorUserId: OWNER,
    role,
    permissions: READ_LOGS,
    ...request,
  });
  const create = (role: string, request: RoleRequest = {}) =>
    harness.execute(new CreateOrganizationRoleCommand(requestOf(role, request)));
  const update = (role: string, request: RoleRequest = {}) =>
    harness.execute(new UpdateOrganizationRoleCommand(requestOf(role, request)));
  const remove = (role: string, actorUserId = OWNER) =>
    harness.execute(new DeleteOrganizationRoleCommand({ organizationId: ORG, actorUserId, role }));
  const listCustom = async (organizationId = ORG) => {
    const { data } = await harness.query(new ListOrganizationRolesQuery(organizationId));
    return data.filter(({ system }) => !system);
  };
  const seedRole = (role: string, organizationId = ORG) =>
    harness.owner.db.orm.public.OrganizationRole.create({
      organizationId,
      role,
      permission: statementsOf(READ_LOGS),
    });
  const fillRoles = (count: number) =>
    harness.owner.db.orm.public.OrganizationRole.createAll(
      Array.from({ length: count }, (_, index) => ({
        organizationId: ORG,
        role: `filler-${index}`,
        permission: '{}',
      })),
    );
  const holdRoles = (role: string) =>
    harness.owner
      .writeTarget()
      .orm.public.Member.where({ organizationId: ORG, userId: OWNER })
      .updateAndCount({ role });
  const heldRoles = async () => {
    const member = await harness.owner.db.orm.public.Member.whereUnique({
      organizationId: ORG,
      userId: OWNER,
    }).firstOrThrow();
    return member.role;
  };
  const storedRole = (role: string) =>
    harness.owner.writeTarget().orm.public.OrganizationRole.where({ organizationId: ORG, role });

  it('are listed with the system roles first, in the order of their names', async () => {
    await seedRole('sales');
    await seedRole('auditor');
    await seedRole('other', OTHER_ORG);

    const { data } = await harness.query(new ListOrganizationRolesQuery(ORG));

    expect(data.map(({ role, system }) => ({ role, system }))).toEqual([
      ...Object.values(SYSTEM_ROLES).map((role) => ({ role, system: true })),
      { role: 'auditor', system: false },
      { role: 'sales', system: false },
    ]);
    expect(data[0]).toEqual({
      id: null,
      role: SYSTEM_ROLES.OWNER,
      system: true,
      permissions: SYSTEM_ROLE_PERMISSIONS[SYSTEM_ROLES.OWNER],
      createdAt: null,
      updatedAt: null,
    });
  });

  it('report who changed the permissions, from what and to what', async () => {
    await harness.asUser(OWNER, async () => {
      await create('sales');
      await update('sales', { permissions: READ_FILES });
      await remove('sales');
    });

    const changes = (await harness.reportedEvents('organizations'))
      .filter(({ eventType }) => eventType === DOMAIN_EVENTS.ORGANIZATIONS_ROLE_CHANGED)
      .map(({ payload }) => organizationRoleChangedPayloadSchema.parse(payload));

    const change = { role: 'sales', actorId: OWNER };
    const [readLogs, readFiles] = [READ_LOGS, READ_FILES].map(statementsOf);
    expect(changes).toEqual([
      { ...change, action: 'INSERT', permissions: readLogs },
      {
        ...change,
        action: 'UPDATE',
        permissions: readFiles,
        previousPermissions: readLogs,
      },
      { ...change, action: 'DELETE', previousPermissions: readFiles },
    ]);
  });

  it('report the previous name after a rename, and no actor for the system', async () => {
    await seedRole('sales');
    await storedRole('sales').updateFirst({ role: 'support' });

    const { payload } = (await harness.reportedEvents('organizations')).at(-1) ?? {};
    const permissions = statementsOf(READ_LOGS);
    expect(organizationRoleChangedPayloadSchema.parse(payload)).toEqual({
      role: 'support',
      action: 'UPDATE',
      previousRole: 'sales',
      permissions,
      previousPermissions: permissions,
    });
  });

  describe('create', () => {
    it('stores the role for the organization', async () => {
      const created = await create('sales');

      expect(created).toEqual({
        id: expect.any(String),
        role: 'sales',
        system: false,
        permissions: READ_LOGS,
        createdAt: expect.any(Date),
        updatedAt: null,
      });
      expect(await listCustom()).toEqual([{ ...created, updatedAt: expect.any(Date) }]);
      expect(await listCustom(OTHER_ORG)).toEqual([]);
    });

    it('refuses a name that the organization uses', async () => {
      await seedRole('sales');
      await seedRole('support', OTHER_ORG);

      await expect(create('sales')).rejects.toMatchObject({
        kind: 'conflict',
        code: 'organization_role_already_exists',
      });
      await expect(create('support')).resolves.toBeDefined();
    });

    it('refuses a name that another request takes first', async () => {
      const outcome = harness.loseRaceTo(
        () =>
          harness.owner.writeTarget().orm.public.OrganizationRole.create({
            organizationId: ORG,
            role: 'sales',
            permission: '{}',
          }),
        () => create('sales'),
      );

      await expect(outcome).rejects.toMatchObject({ code: 'organization_role_already_exists' });
    });

    it('refuses permissions that the actor does not have in the organization', async () => {
      const admin = await seedMember({ role: SYSTEM_ROLES.ADMIN });
      await seedMember({
        userId: admin,
        organizationId: OTHER_ORG,
        role: SYSTEM_ROLES.OWNER,
      });
      const permissions = [PERMISSIONS.AUDIT_LOG_READ, PERMISSIONS.ORGANIZATION_DELETE];

      await expect(create('sales', { actorUserId: admin, permissions })).rejects.toMatchObject({
        kind: 'forbidden',
        code: 'organization_role_exceeds_grant',
      });
      expect(await listCustom()).toEqual([]);
      await expect(create('sales', { permissions })).resolves.toMatchObject({ permissions });
    });

    it('refuses a role above the limit and leaves other organizations alone', async () => {
      await fillRoles(MAX_ROLES_PER_ORGANIZATION);
      await seedMember({
        userId: OWNER,
        organizationId: OTHER_ORG,
        role: SYSTEM_ROLES.OWNER,
      });

      await expect(create('sales')).rejects.toMatchObject({
        kind: 'conflict',
        code: 'organization_role_limit_reached',
      });
      await expect(create('filler-0')).rejects.toMatchObject({
        code: 'organization_role_already_exists',
      });
      await expect(create('sales', { organizationId: OTHER_ORG })).resolves.toBeDefined();
    });

    it('lets one of two concurrent requests take the last place', async () => {
      await fillRoles(MAX_ROLES_PER_ORGANIZATION - 1);

      const results = await Promise.allSettled([create('sales'), create('support')]);

      expect(results.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
      expect(await listCustom()).toHaveLength(MAX_ROLES_PER_ORGANIZATION);
    });
  });

  describe('update', () => {
    it('replaces the permissions only in the organization', async () => {
      const { id } = await seedRole('sales');
      await seedRole('sales', OTHER_ORG);

      const updated = await update('sales', { permissions: READ_FILES });

      expect(updated).toMatchObject({ id, role: 'sales', permissions: READ_FILES });
      expect(updated.updatedAt).toBeInstanceOf(Date);
      expect(await listCustom()).toMatchObject([{ id, permissions: READ_FILES }]);
      expect(await listCustom(OTHER_ORG)).toMatchObject([{ permissions: READ_LOGS }]);
    });

    it('answers not_found for a role that the organization does not define', async () => {
      await seedRole('sales', OTHER_ORG);

      await expect(update('sales')).rejects.toMatchObject({
        kind: 'not_found',
        code: 'organization_role_not_found',
      });
    });

    it('refuses permissions that the actor does not have', async () => {
      await create('sales', { permissions: READ_FILES });
      const viewer = await seedMember({ role: SYSTEM_ROLES.VIEWER });

      await expect(
        update('sales', { actorUserId: viewer, permissions: [PERMISSIONS.MEMBER_REMOVE] }),
      ).rejects.toMatchObject({ kind: 'forbidden' });
      expect(await listCustom()).toMatchObject([{ permissions: READ_FILES }]);
    });

    it('refuses a role with a permission that the actor does not have', async () => {
      await seedRole('sales');
      const viewer = await seedMember({ role: SYSTEM_ROLES.VIEWER });

      await expect(
        update('sales', { actorUserId: viewer, permissions: [PERMISSIONS.MEMBER_READ] }),
      ).rejects.toMatchObject({ kind: 'forbidden', code: 'organization_role_exceeds_grant' });
      expect(await listCustom()).toMatchObject([{ permissions: READ_LOGS }]);
    });

    describe('when another request', () => {
      const deleteFirst = () => storedRole('sales').deleteFirst();
      const retryable = { kind: 'conflict', code: 'conflict', permanent: false };

      beforeEach(() => seedRole('sales'));

      it('changes the role first, answers a conflict that can be retried', async () => {
        const outcome = harness.loseRaceTo(
          () =>
            storedRole('sales').updateFirst({
              permission: statementsOf([PERMISSIONS.MEMBER_READ]),
            }),
          () => update('sales', { permissions: READ_FILES }),
        );

        await expect(outcome).rejects.toMatchObject(retryable);
        expect(await listCustom()).toMatchObject([{ permissions: [PERMISSIONS.MEMBER_READ] }]);
      });

      it('replaces the role first, answers a conflict that can be retried', async () => {
        const id = generateId();
        const outcome = harness.loseRaceTo(
          async () => {
            await deleteFirst();
            await harness.owner.writeTarget().orm.public.OrganizationRole.create({
              id,
              organizationId: ORG,
              role: 'sales',
              permission: statementsOf(READ_LOGS),
            });
          },
          () => update('sales', { permissions: READ_FILES }),
        );

        await expect(outcome).rejects.toMatchObject(retryable);
        expect(await listCustom()).toMatchObject([{ id, permissions: READ_LOGS }]);
      });

      it('deletes the role first, answers not_found', async () => {
        const outcome = harness.loseRaceTo(deleteFirst, () => update('sales'));

        await expect(outcome).rejects.toMatchObject({ kind: 'not_found' });
      });
    });
  });

  describe('delete', () => {
    const inUse = { kind: 'conflict', code: 'organization_role_in_use' };
    const invite = (expiresInMs: number, status = 'pending') =>
      harness.owner.db.orm.public.Invitation.create({
        organizationId: ORG,
        inviterId: OWNER,
        email: 'invitee@test.local',
        role: 'member,sales',
        status,
        expiresAt: new Date(Date.now() + expiresInMs),
      });

    it('removes a role one time and only in the organization', async () => {
      await seedRole('sales');
      await seedRole('sales', OTHER_ORG);
      await seedMember({ organizationId: OTHER_ORG, role: 'sales' });

      await remove('sales');

      expect(await listCustom()).toEqual([]);
      expect(await listCustom(OTHER_ORG)).toHaveLength(1);
      await expect(remove('sales')).rejects.toMatchObject({
        kind: 'not_found',
        code: 'organization_role_not_found',
      });
    });

    it('refuses a role with a permission that the actor does not have', async () => {
      await seedRole('sales');
      const viewer = await seedMember({ role: SYSTEM_ROLES.VIEWER });

      await expect(remove('sales', viewer)).rejects.toMatchObject({
        kind: 'forbidden',
        code: 'organization_role_exceeds_grant',
      });
      expect(await listCustom()).toHaveLength(1);
    });

    it('answers a conflict that can be retried when another request changes the role first', async () => {
      await seedRole('sales');

      const outcome = harness.loseRaceTo(
        () => storedRole('sales').updateFirst({ permission: statementsOf(READ_FILES) }),
        () => remove('sales'),
      );

      await expect(outcome).rejects.toMatchObject({ kind: 'conflict', permanent: false });
      expect(await listCustom()).toMatchObject([{ permissions: READ_FILES }]);
    });

    it.each(['sales', 'sales lead'])('refuses "%s" while a member has it', async (role) => {
      await seedRole(role);
      await holdRoles(`owner, ${role}`);

      await expect(remove(role)).rejects.toMatchObject(inUse);
      expect(await listCustom()).toHaveLength(1);
    });

    it('ignores a member who has a role with a similar name', async () => {
      for (const role of ['sales', 'salesperson', 'sales lead', 'saleslead']) await seedRole(role);
      await holdRoles('owner,salesperson,sales lead');

      await remove('sales');
      await remove('saleslead');

      expect((await listCustom()).map(({ role }) => role)).toEqual(['sales lead', 'salesperson']);
    });

    it('refuses a role that an open invitation names', async () => {
      await seedRole('sales');
      await invite(MINUTE_MS);

      await expect(remove('sales')).rejects.toMatchObject(inUse);
    });

    it.each([
      { invitation: 'expired', expiresInMs: -MINUTE_MS, status: 'pending' },
      { invitation: 'accepted', expiresInMs: MINUTE_MS, status: 'accepted' },
    ])('ignores an $invitation invitation', async ({ expiresInMs, status }) => {
      await seedRole('sales');
      await invite(expiresInMs, status);

      await expect(remove('sales')).resolves.toBeUndefined();
    });

    it('refuses a role that another request gives to a member first', async () => {
      await seedRole('sales');

      const outcome = harness.loseRaceTo(
        () => holdRoles('owner,sales'),
        () => remove('sales'),
      );

      await expect(outcome).rejects.toMatchObject(inUse);
      expect(await listCustom()).toHaveLength(1);
    });

    it('keeps a role that another request creates again with the same name', async () => {
      await seedRole('sales');

      const outcome = harness.loseRaceTo(
        async () => {
          await storedRole('sales').deleteFirst();
          await harness.owner.writeTarget().orm.public.OrganizationRole.create({
            organizationId: ORG,
            role: 'sales',
            permission: statementsOf(READ_FILES),
          });
        },
        () => remove('sales'),
      );

      await expect(outcome).rejects.toMatchObject({ kind: 'not_found' });
      expect(await listCustom()).toMatchObject([{ permissions: READ_FILES }]);
    });

    it('answers not_found when another request deletes the role first', async () => {
      await seedRole('sales');

      const outcome = harness.loseRaceTo(
        () => storedRole('sales').deleteFirst(),
        () => remove('sales'),
      );

      await expect(outcome).rejects.toMatchObject({ kind: 'not_found' });
    });
  });

  describe('with statements that only Better Auth uses', () => {
    const AUTH_STATEMENTS = '{"ac":["create","read","update","delete"],"audit_log":["read"]}';
    const exceedsGrant = { kind: 'forbidden', code: 'organization_role_exceeds_grant' };
    let admin: string;

    beforeEach(async () => {
      await harness.owner.db.orm.public.OrganizationRole.create({
        organizationId: ORG,
        role: 'keeper',
        permission: AUTH_STATEMENTS,
      });
      admin = await seedMember({ role: SYSTEM_ROLES.ADMIN });
    });

    describe.each([
      { state: 'a member holds', prepare: () => seedMember({ role: 'keeper' }) },
      { state: 'nobody holds', prepare: () => Promise.resolve() },
    ])('that $state', ({ prepare }) => {
      beforeEach(prepare);

      it.each([
        { change: 'changed', run: () => update('keeper', { actorUserId: admin }) },
        { change: 'deleted', run: () => remove('keeper', admin) },
      ])('cannot be $change by an administrator', async ({ run }) => {
        await expect(run()).rejects.toMatchObject(exceedsGrant);
        expect(await storedRole('keeper').first()).toMatchObject({ permission: AUTH_STATEMENTS });
      });
    });

    it('can be changed by an owner', async () => {
      await expect(update('keeper', { permissions: READ_FILES })).resolves.toMatchObject({
        permissions: READ_FILES,
      });
    });

    it('can be deleted by an owner', async () => {
      await remove('keeper');

      expect(await listCustom()).toEqual([]);
    });
  });

  it.each([
    { change: 'create', run: () => create('support') },
    { change: 'update', run: () => update('sales') },
    { change: 'delete', run: () => remove('sales') },
  ])('refuse to $change inside the transaction of another operation', async ({ run }) => {
    await seedRole('sales');
    const prisma = harness.module.get(PrismaService, { strict: false });

    await expect(prisma.transaction<unknown>(run)).rejects.toThrow('Nested prisma.transaction()');
    expect(await listCustom()).toMatchObject([{ role: 'sales' }]);
  });

  describe('of a member, by the rules of the database,', () => {
    const refusedBy = (constraint: string) => ({ constraint });

    it('can be each system role and each role of the organization', async () => {
      await seedRole('sales lead');
      const roles = ` ${Object.values(SYSTEM_ROLES).join(', ')},  sales lead `;

      await holdRoles(roles);

      expect(await heldRoles()).toBe(roles);
    });

    it.each(['ghost', 'saleslead', 'other'])('cannot be "%s"', async (role) => {
      await seedRole('sales lead');
      await seedRole('other', OTHER_ORG);

      await expect(holdRoles(`owner, ${role}`)).rejects.toMatchObject(
        refusedBy('members_role_defined'),
      );
      expect(await heldRoles()).toBe(SYSTEM_ROLES.OWNER);
    });

    it('cannot be a role that another request deletes first', async () => {
      await seedRole('sales');

      const outcome = harness.loseRaceTo(
        () => storedRole('sales').deleteFirst(),
        async () =>
          harness.owner.db.orm.public.Member.where({ userId: OWNER }).updateAndCount({
            role: 'owner,sales',
          }),
      );

      await expect(outcome).rejects.toMatchObject(refusedBy('members_role_defined'));
      expect(await heldRoles()).toBe(SYSTEM_ROLES.OWNER);
    });

    it('stay when the member gets one more role, also if one is not defined now', async () => {
      await seedRole('sales');
      await seedRole('support');
      await holdRoles('owner, sales');
      await harness.sql('ALTER TABLE organization_roles DISABLE TRIGGER organization_roles_unheld');
      try {
        await storedRole('sales').deleteFirst();
      } finally {
        await harness.sql(
          'ALTER TABLE organization_roles ENABLE TRIGGER organization_roles_unheld',
        );
      }

      await holdRoles('owner, sales, support');

      expect(await heldRoles()).toBe('owner, sales, support');
    });

    it('cannot be renamed, but go with the organization', async () => {
      const { db } = harness.owner;
      await seedRole('sales');
      await holdRoles('owner, sales');

      await expect(storedRole('sales').updateFirst({ role: 'closers' })).rejects.toMatchObject(
        refusedBy('organization_roles_unheld'),
      );
      await db.orm.public.Organization.where({ id: ORG }).deleteFirst();

      expect(
        (await db.orm.public.OrganizationRole.aggregate((rows) => ({ total: rows.count() }))).total,
      ).toBe(0);
    });
  });
});
