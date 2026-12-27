import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AuthorizationModule } from '@nestjs-fastify-nx/infra/authorization';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import { DOMAIN_EVENTS, generateId, PERMISSIONS, SYSTEM_ROLES } from '@nestjs-fastify-nx/shared';
import { createModuleHarness, type ModuleHarness } from '@nestjs-fastify-nx/testing';
import { UsersModule } from '../users/users.module';
import { CreateOrganizationRoleCommand } from './application/commands/create-organization-role';
import { CreateTeamCommand } from './application/commands/create-team';
import { EnsurePersonalOrganizationCommand } from './application/commands/ensure-personal-organization';
import { UpdateOrganizationRoleCommand } from './application/commands/update-organization-role';
import { UpdateTeamCommand } from './application/commands/update-team';
import { GetCurrentOrganizationQuery } from './application/queries/get-current-organization';
import { ListInvitationsQuery } from './application/queries/list-invitations';
import { organizationCreatedPayloadSchema, organizationMemberAddedPayloadSchema } from './contract';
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

const MINUTE_MS = 60_000;
const OPTIONS = {
  imports: [AuthorizationModule, UsersModule, OrganizationsModule],
  prisma: PrismaService,
  overrides: [WITHOUT_EMAIL_QUEUE],
};

type Harness = ModuleHarness<PrismaService>;

async function seedOrganizations(harness: Harness): Promise<void> {
  await harness.owner.db.orm.public.Organization.createAll(ORGANIZATIONS);
  await storeOwner(harness);
}
const seedMember = (harness: Harness, values: MemberValues = {}) => storeMember(harness, values);
const ensurePersonal = (harness: Harness, userId: string) =>
  harness.execute(new EnsurePersonalOrganizationCommand(userId));
const seedInvitation = (
  { owner }: Harness,
  values: { status?: string; expiresAt?: Date; organizationId?: string } = {},
) =>
  owner.db.orm.public.Invitation.create({
    organizationId: ORG,
    inviterId: OWNER,
    email: `${generateId()}@test.local`,
    expiresAt: new Date(Date.now() + MINUTE_MS),
    ...values,
  });

describe('organizations', () => {
  let harness: Harness;

  beforeAll(async () => {
    harness = await createModuleHarness(OPTIONS);
  });

  afterAll(() => harness?.close());

  beforeEach(() => harness.reset());

  describe('current organization', () => {
    it('counts members, teams and the invitations that a person can still accept', async () => {
      const { owner } = harness;
      await seedOrganizations(harness);
      await seedMember(harness);
      await seedMember(harness, { organizationId: OTHER_ORG });
      await owner.db.orm.public.Team.create({ organizationId: ORG, name: 'Platform' });
      await seedInvitation(harness);
      await seedInvitation(harness, { expiresAt: new Date(Date.now() - MINUTE_MS) });
      await seedInvitation(harness, { status: 'accepted' });

      expect(await harness.query(new GetCurrentOrganizationQuery(ORG))).toEqual({
        id: ORG,
        name: 'First',
        slug: 'first',
        logo: null,
        createdAt: expect.any(Date),
        memberCount: 2,
        teamCount: 1,
        pendingInvitationCount: 1,
      });
    });

    it('answers not_found when the organization is gone', async () => {
      await expect(
        harness.query(new GetCurrentOrganizationQuery(generateId())),
      ).rejects.toMatchObject({ kind: 'not_found', code: 'organization_not_found' });
    });
  });

  describe('personal organization', () => {
    const USER = generateId();
    const ensure = () => ensurePersonal(harness, USER);

    beforeEach(() =>
      harness.owner.db.orm.public.User.create({
        id: USER,
        name: '  Workspace Owner  ',
        email: 'person@test.local',
      }),
    );

    it('is created with the user as its owner and is reported one time', async () => {
      const { db } = harness.owner;

      const id = await ensure();

      const { name, slug } = await db.orm.public.Organization.where({ id }).firstOrThrow();
      expect(name).toBe('Workspace Owner');
      expect(slug).toMatch(/^ws-[a-f0-9]{32}$/);
      expect(slug).not.toContain(USER.replace(/-/g, ''));
      expect(await db.orm.public.Member.all()).toMatchObject([
        { organizationId: id, userId: USER, role: SYSTEM_ROLES.OWNER },
      ]);
      const reported = await harness.reportedEvents('organizations');
      const payloadOf = (type: string) =>
        reported.find(({ eventType }) => eventType === type)?.payload;
      expect(reported).toHaveLength(2);
      expect(
        organizationCreatedPayloadSchema.parse(payloadOf(DOMAIN_EVENTS.ORGANIZATIONS_CREATED)),
      ).toEqual({ name, slug });
      expect(
        organizationMemberAddedPayloadSchema.parse(
          payloadOf(DOMAIN_EVENTS.ORGANIZATIONS_MEMBER_ADDED),
        ),
      ).toEqual({ userId: USER, role: SYSTEM_ROLES.OWNER });
    });

    it('gets the first part of the email address when the user has no name', async () => {
      await harness.owner.db.orm.public.User.where({ id: USER }).updateFirst({ name: '  ' });

      const id = await ensure();

      expect(
        await harness.owner.db.orm.public.Organization.where({ id }).firstOrThrow(),
      ).toMatchObject({ name: 'person' });
    });

    it('is not created for a member; the first membership counts', async () => {
      const { db } = harness.owner;
      await seedOrganizations(harness);
      await seedMember(harness, { userId: USER, organizationId: OTHER_ORG });
      await seedMember(harness, { userId: USER });
      await db.orm.public.Member.where({ userId: USER, organizationId: ORG }).updateAndCount({
        createdAt: new Date('2026-01-01'),
      });

      expect(await ensure()).toBe(ORG);
      expect(
        (await db.orm.public.Organization.aggregate((rows) => ({ total: rows.count() }))).total,
      ).toBe(2);
    });

    it('is created one time for simultaneous sessions', async () => {
      const ids = await Promise.all(Array.from({ length: 5 }, ensure));

      expect(new Set(ids).size).toBe(1);
      expect(
        (
          await harness.owner.db.orm.public.Organization.aggregate((rows) => ({
            total: rows.count(),
          }))
        ).total,
      ).toBe(1);
      expect(
        (await harness.owner.db.orm.public.Member.aggregate((rows) => ({ total: rows.count() })))
          .total,
      ).toBe(1);
    });

    it('goes with the transaction of the caller', async () => {
      const prisma = harness.module.get(PrismaService, { strict: false });

      await expect(
        prisma.transaction(async () => {
          await ensure();
          throw new Error('sign-up failed');
        }),
      ).rejects.toThrow('sign-up failed');

      expect(
        (
          await harness.owner.db.orm.public.Organization.aggregate((rows) => ({
            total: rows.count(),
          }))
        ).total,
      ).toBe(0);
      expect(await harness.reportedEvents('organizations')).toEqual([]);
    });
  });
});

describe('organizations with a replica that is behind', () => {
  let harness: Harness;

  beforeAll(async () => {
    harness = await createModuleHarness({ ...OPTIONS, replica: 'stale' });
    await seedOrganizations(harness);
  });

  afterAll(() => harness?.close());

  it('sees its own writes immediately', async () => {
    const role = {
      organizationId: ORG,
      actorUserId: OWNER,
      role: 'sales',
      permissions: [PERMISSIONS.AUDIT_LOG_READ],
    };
    const { id: invitationId } = await seedInvitation(harness);
    await harness.execute(new CreateOrganizationRoleCommand(role));
    const team = await harness.execute(new CreateTeamCommand(ORG, 'Platform'));

    await expect(harness.execute(new UpdateOrganizationRoleCommand(role))).resolves.toBeDefined();
    await expect(
      harness.execute(new UpdateTeamCommand(ORG, team.id, 'Core')),
    ).resolves.toMatchObject({ name: 'Core' });
    expect(await harness.query(new ListInvitationsQuery(ORG, 10))).toMatchObject({
      data: [{ id: invitationId }],
    });
    expect(await harness.query(new GetCurrentOrganizationQuery(ORG))).toMatchObject({
      memberCount: 1,
      teamCount: 1,
    });
    expect(await ensurePersonal(harness, OWNER)).toBe(ORG);
  });
});
