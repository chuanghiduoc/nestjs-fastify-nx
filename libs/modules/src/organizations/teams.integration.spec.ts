import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AuthorizationModule } from '@nestjs-fastify-nx/infra/authorization';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import { DOMAIN_EVENTS, generateId } from '@nestjs-fastify-nx/shared';
import { createModuleHarness, type ModuleHarness } from '@nestjs-fastify-nx/testing';
import { UsersModule } from '../users/users.module';
import { CreateTeamCommand } from './application/commands/create-team';
import { DeleteTeamCommand } from './application/commands/delete-team';
import { UpdateTeamCommand } from './application/commands/update-team';
import { ListTeamsQuery, type ListTeamsFilters } from './application/queries/list-teams';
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

const NAME_TAKEN = { kind: 'conflict', code: 'team_name_taken' };
const NOT_FOUND = { kind: 'not_found', code: 'team_not_found' };

describe('teams', () => {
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
  const create = (name: string) => harness.execute(new CreateTeamCommand(ORG, name));
  const rename = (id: string, name: string) =>
    harness.execute(new UpdateTeamCommand(ORG, id, name));
  const remove = (id: string) => harness.execute(new DeleteTeamCommand(ORG, id));
  const list = (filters: ListTeamsFilters = {}, limit = 10) =>
    harness.query(new ListTeamsQuery(ORG, limit, filters));
  async function seedTeam(
    name: string,
    values: { organizationId?: string; createdAt?: Date } = {},
  ) {
    const id = generateId();
    await harness.owner.db.orm.public.Team.create({ id, organizationId: ORG, name, ...values });
    return id;
  }
  const storedTeam = (id: string) => harness.owner.db.orm.public.Team.where({ id }).first();

  it('report who created, renamed and deleted them', async () => {
    await harness.asUser(OWNER, async () => {
      const { id } = await create('Platform');
      await rename(id, 'Core');
      await remove(id);
    });

    const reported = await harness.reportedEvents('organizations');
    expect(reported.slice(-3)).toMatchObject(
      [
        DOMAIN_EVENTS.ORGANIZATIONS_TEAM_CREATED,
        DOMAIN_EVENTS.ORGANIZATIONS_TEAM_RENAMED,
        DOMAIN_EVENTS.ORGANIZATIONS_TEAM_DELETED,
      ].map((eventType) => ({ eventType, payload: { actorId: OWNER } })),
    );
  });

  describe('create', () => {
    it('stores a team without members', async () => {
      const created = await create('Platform');

      expect(created).toEqual({
        id: expect.any(String),
        name: 'Platform',
        memberCount: 0,
        createdAt: expect.any(Date),
        updatedAt: null,
      });
      const { id, name, createdAt } = created;
      expect(await storedTeam(id)).toMatchObject({ organizationId: ORG, name, createdAt });
    });

    it('refuses a name that the organization uses', async () => {
      await seedTeam('Platform');
      await seedTeam('Support', { organizationId: OTHER_ORG });

      await expect(create('Platform')).rejects.toMatchObject(NAME_TAKEN);
      await expect(create('Support')).resolves.toBeDefined();
    });

    it('fails when the organization does not exist', async () => {
      await expect(
        harness.execute(new CreateTeamCommand(generateId(), 'Platform')),
      ).rejects.toMatchObject({ sqlState: '23503' });
    });
  });

  describe('list', () => {
    it('returns the teams of the organization with their number of members', async () => {
      const older = await seedTeam('Older', { createdAt: new Date('2026-07-01') });
      const newer = await seedTeam('Newer', { createdAt: new Date('2026-07-02') });
      await seedTeam('Other', { organizationId: OTHER_ORG });
      const colleague = await seedMember();
      await harness.owner.db.orm.public.TeamMember.createAll(
        [OWNER, colleague].map((userId) => ({ teamId: older, userId })),
      );

      expect(await list()).toMatchObject({
        hasMore: false,
        data: [
          { id: newer, name: 'Newer', memberCount: 0 },
          { id: older, name: 'Older', memberCount: 2 },
        ],
      });
    });

    it('continues after the cursor when teams have the same time', async () => {
      const createdAt = new Date('2026-07-01');
      const ids = [];
      for (const name of ['Paged 1', 'Paged 2', 'Paged 3']) {
        ids.push(await seedTeam(name, { createdAt }));
      }
      await seedTeam('Unrelated', { createdAt });

      const first = await list({ search: 'paged' }, 2);
      const startingAfter = first.lastCursor ?? undefined;
      const second = await list({ search: 'paged', startingAfter }, 2);

      expect(first).toMatchObject({ hasMore: true, data: [{ id: ids[2] }, { id: ids[1] }] });
      expect(second).toMatchObject({ hasMore: false, data: [{ id: ids[0] }] });
    });

    it.each([
      { search: '50%_off', found: '50%_off' },
      { search: '50XOFF', found: '50Xoff' },
      { search: 'has_', found: 'has_underscore' },
    ])('searches for $search as literal text', async ({ search, found }) => {
      for (const name of ['50%_off', '50Xoff', 'has_underscore', 'hasXunderscore']) {
        await seedTeam(name);
      }

      const { data } = await list({ search });

      expect(data.map(({ name }) => name)).toEqual([found]);
    });

    it('rejects a malformed cursor', async () => {
      await expect(list({ startingAfter: '!!!' })).rejects.toMatchObject({
        kind: 'malformed',
        code: 'invalid_cursor',
      });
    });
  });

  describe('rename', () => {
    it('changes the name and keeps the number of members', async () => {
      const id = await seedTeam('Platform');
      await harness.owner.db.orm.public.TeamMember.create({ teamId: id, userId: OWNER });

      const renamed = await rename(id, 'Core');

      expect(renamed).toMatchObject({ id, name: 'Core', memberCount: 1 });
      expect(renamed.updatedAt).toBeInstanceOf(Date);
      expect(await storedTeam(id)).toMatchObject({ name: 'Core' });
    });

    it('refuses a name that the organization uses', async () => {
      const id = await seedTeam('Platform');
      await seedTeam('Core');

      await expect(rename(id, 'Core')).rejects.toMatchObject(NAME_TAKEN);
    });

    it('answers not_found for a team of another organization', async () => {
      const id = await seedTeam('Other', { organizationId: OTHER_ORG });

      await expect(rename(id, 'Mine')).rejects.toMatchObject(NOT_FOUND);
      expect(await storedTeam(id)).toMatchObject({ name: 'Other' });
    });

    it('answers a conflict that can be retried when another request renames it first', async () => {
      const id = await seedTeam('Platform');

      const outcome = harness.loseRaceTo(
        () =>
          harness.owner.writeTarget().orm.public.Team.where({ id }).updateFirst({ name: 'Core' }),
        () => rename(id, 'Infrastructure'),
      );

      await expect(outcome).rejects.toMatchObject({
        kind: 'conflict',
        code: 'conflict',
        permanent: false,
      });
      expect(await storedTeam(id)).toMatchObject({ name: 'Core' });
    });

    it('succeeds when only the number of members changes at the same time', async () => {
      const id = await seedTeam('Platform');

      const outcome = harness.loseRaceTo(
        () =>
          harness.owner.writeTarget().orm.public.Team.where({ id }).updateFirst({ memberCount: 1 }),
        () => rename(id, 'Core'),
      );

      await expect(outcome).resolves.toMatchObject({ name: 'Core' });
    });

    it('answers not_found when another request deletes it first', async () => {
      await seedTeam('Support');
      const id = await seedTeam('Platform');

      const outcome = harness.loseRaceTo(
        () => harness.owner.writeTarget().orm.public.Team.where({ id }).deleteFirst(),
        () => rename(id, 'Core'),
      );

      await expect(outcome).rejects.toMatchObject(NOT_FOUND);
    });
  });

  describe('delete', () => {
    it('removes the team one time', async () => {
      const id = await seedTeam('Platform');

      await remove(id);

      expect(await storedTeam(id)).toBeNull();
      await expect(remove(id)).rejects.toMatchObject(NOT_FOUND);
    });

    it('answers not_found for a team of another organization and keeps it', async () => {
      const id = await seedTeam('Other', { organizationId: OTHER_ORG });

      await expect(remove(id)).rejects.toMatchObject(NOT_FOUND);
      expect(await storedTeam(id)).not.toBeNull();
    });
  });
});
