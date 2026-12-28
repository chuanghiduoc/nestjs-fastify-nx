import { all } from '@prisma/orm-postgres/orm-client';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AuthorizationModule } from '@nestjs-fastify-nx/infra/authorization';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import {
  DOMAIN_EVENTS,
  generateId,
  PLATFORM_ROLES,
  SYSTEM_ROLES,
  USER_STATUS,
} from '@nestjs-fastify-nx/shared';
import { createModuleHarness, type ModuleHarness } from '@nestjs-fastify-nx/testing';
import { UsersModule } from '../users/users.module';
import { ListMembersQuery, type ListMembersFilters } from './application/queries/list-members';
import {
  organizationDeletedPayloadSchema,
  organizationMemberRemovedPayloadSchema,
  organizationMemberRoleUpdatedPayloadSchema,
} from './contract';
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

describe('organization members', () => {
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
  const list = (filters: ListMembersFilters = {}, limit = 10) =>
    harness.query(new ListMembersQuery(ORG, limit, filters));
  const found = async (filters: ListMembersFilters) =>
    (await list(filters)).data.map(({ id }) => id);

  it('are listed with their role in the organization, not on the platform', async () => {
    const viewer = await seedMember({
      email: 'viewer@test.local',
      name: 'Viewer',
      role: SYSTEM_ROLES.VIEWER,
    });
    await harness.owner.db.orm.public.User.where({ id: viewer }).updateFirst({
      role: PLATFORM_ROLES.ADMIN,
    });
    await seedMember({ organizationId: OTHER_ORG });
    await harness.owner.db.orm.public.User.create({ email: 'nobody@test.local', name: 'Nobody' });

    const { data } = await list();

    expect(data.map(({ id }) => id)).toEqual([viewer, OWNER]);
    expect(data[0]).toEqual({
      id: viewer,
      email: 'viewer@test.local',
      name: 'Viewer',
      role: SYSTEM_ROLES.VIEWER,
      status: USER_STATUS.ACTIVE,
      createdAt: expect.any(Date),
      updatedAt: expect.any(Date),
    });
  });

  it('are listed page by page from the newest membership, not the newest account', async () => {
    const { db } = harness.owner;
    const oldAccount = generateId();
    await db.orm.public.User.create({ id: oldAccount, email: 'old@test.local', name: 'Old' });
    const newAccount = await seedMember();
    await seedMember({ userId: oldAccount });
    await db.orm.public.Member.where(all()).updateAndCount({ createdAt: new Date('2026-07-01') });

    const first = await list({}, 2);
    const second = await list({ startingAfter: first.lastCursor ?? undefined }, 2);

    expect(first).toMatchObject({ hasMore: true, data: [{ id: oldAccount }, { id: newAccount }] });
    expect(second).toMatchObject({ hasMore: false, data: [{ id: OWNER }] });
  });

  it('are filtered by the status of the account', async () => {
    const banned = await seedMember();
    await harness.owner.db.orm.public.User.where({ id: banned }).updateFirst({
      status: USER_STATUS.BANNED,
    });

    expect(await found({ status: USER_STATUS.BANNED })).toEqual([banned]);
  });

  it.each([
    { search: 'ALPHA', email: 'alpha@test.local' },
    { search: '50%off', email: '50%off@test.local' },
    { search: 'has_', email: 'has_underscore@test.local' },
    { search: 'full NAME', email: 'named@test.local' },
  ])('are searched for $search as literal text', async ({ search, email }) => {
    for (const name of ['alpha', '50%off', 'has_underscore', '50-off-hasxunderscore']) {
      await seedMember({ email: `${name}@test.local` });
    }
    await seedMember({ email: 'named@test.local', name: 'Full Name' });

    const { data } = await list({ search });

    expect(data.map((member) => member.email)).toEqual([email]);
  });

  it.each(['admin', 'admin,billing', 'billing,admin', 'billing,admin,support'])(
    'are found by the role admin in "%s"',
    async (role) => {
      await harness.owner.db.orm.public.OrganizationRole.createAll(
        ['support', 'superadmin', 'admin2'].map((name) => ({
          organizationId: ORG,
          role: name,
          permission: '{}',
        })),
      );
      const admin = await seedMember({ role });
      await seedMember({ role: 'superadmin,admin2' });

      expect(await found({ role: SYSTEM_ROLES.ADMIN })).toEqual([admin]);
    },
  );

  it('of another organization stay hidden when role and search are combined', async () => {
    const role = SYSTEM_ROLES.ADMIN;
    const mine = await seedMember({ role, email: 'admin-1@test.local' });
    await seedMember({ role, email: 'other@test.local' });
    await seedMember({
      role,
      email: 'admin-2@test.local',
      organizationId: OTHER_ORG,
    });

    expect(await found({ role, search: 'admin-' })).toEqual([mine]);
  });

  it('cannot be listed with a malformed cursor', async () => {
    await expect(list({ startingAfter: '!!!' })).rejects.toMatchObject({
      kind: 'malformed',
      code: 'invalid_cursor',
      permanent: true,
    });
  });

  it('report a new role, their removal and the end of the organization', async () => {
    const { db } = harness.owner;
    await db.orm.public.Member.where(all()).updateAndCount({ role: SYSTEM_ROLES.ADMIN });
    await db.orm.public.Member.where(all()).deleteAndCount();
    await db.orm.public.Organization.where({ id: ORG }).deleteFirst();

    const reported = await harness.reportedEvents('organizations');
    const payloadOf = (type: string) =>
      reported.find(({ eventType, aggregateId }) => eventType === type && aggregateId === ORG)
        ?.payload;

    expect(
      organizationMemberRoleUpdatedPayloadSchema.parse(
        payloadOf(DOMAIN_EVENTS.ORGANIZATIONS_MEMBER_ROLE_UPDATED),
      ),
    ).toEqual({ userId: OWNER, oldRole: SYSTEM_ROLES.OWNER, role: SYSTEM_ROLES.ADMIN });
    expect(
      organizationMemberRemovedPayloadSchema.parse(
        payloadOf(DOMAIN_EVENTS.ORGANIZATIONS_MEMBER_REMOVED),
      ),
    ).toEqual({ userId: OWNER, role: SYSTEM_ROLES.ADMIN });
    expect(
      organizationDeletedPayloadSchema.parse(payloadOf(DOMAIN_EVENTS.ORGANIZATIONS_DELETED)),
    ).toEqual({ name: 'First', slug: 'first' });
  });
});
