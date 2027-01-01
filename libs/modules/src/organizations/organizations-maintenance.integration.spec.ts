import { Logger } from '@nestjs/common';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import { generateId } from '@nestjs-fastify-nx/shared';
import { createModuleHarness, type ModuleHarness } from '@nestjs-fastify-nx/testing';
import { PurgeExpiredInvitationsCommand } from './application/commands/purge-expired-invitations';
import { ScheduleMemberlessDeletionsCommand } from './application/commands/schedule-memberless-deletions';
import { PurgeScheduledOrganizationsCommand } from './application/commands/purge-scheduled-organizations';
import { organizationDeletionScheduledPayloadSchema } from './contract';
import { OrganizationsMaintenanceModule } from './organizations-maintenance.module';
import {
  ORG,
  ORGANIZATIONS,
  OTHER_ORG,
  OWNER,
  storeMember,
  storeOwner,
} from './testing/organization-rows';

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

function stubBatches(batchSize = '', maxBatches = ''): void {
  vi.stubEnv('ORGANIZATION_PURGE_BATCH_SIZE', batchSize);
  vi.stubEnv('ORGANIZATION_PURGE_MAX_BATCHES', maxBatches);
}

const ago = (ms: number) => new Date(Date.now() - ms);

describe('organization maintenance', () => {
  let harness: ModuleHarness<PrismaService>;

  beforeAll(async () => {
    harness = await createModuleHarness({
      imports: [OrganizationsMaintenanceModule],
      prisma: PrismaService,
      role: 'scheduler',
    });
  });

  afterAll(() => harness?.close());

  beforeEach(async () => {
    await harness.reset();
    await harness.owner.db.orm.public.Organization.createAll(ORGANIZATIONS);
    await storeOwner(harness);
  });

  describe('purge of expired invitations', () => {
    const purge = () =>
      harness.asSystem(() => harness.execute(new PurgeExpiredInvitationsCommand()));
    const seedInvitations = (invitations: readonly { status?: string; expiresAt: Date }[]) =>
      harness.owner.db.orm.public.Invitation.createAll(
        invitations.map((invitation, index) => ({
          organizationId: ORG,
          inviterId: OWNER,
          email: `guest-${index}@test.local`,
          ...invitation,
        })),
      );

    beforeEach(() => {
      for (const setting of ['RETENTION_DAYS', 'BATCH_SIZE', 'MAX_BATCHES']) {
        vi.stubEnv(`INVITATION_PURGE_${setting}`, '');
      }
    });

    afterEach(() => {
      vi.unstubAllEnvs();
    });

    it('deletes invitations of every status 30 days after they expire', async () => {
      const recent = ago(30 * DAY_MS - MINUTE_MS);
      await seedInvitations([
        { expiresAt: ago(30 * DAY_MS + MINUTE_MS) },
        { expiresAt: ago(30 * DAY_MS + MINUTE_MS), status: 'accepted' },
        { expiresAt: recent },
      ]);

      await expect(purge()).resolves.toBe(2);

      expect(await harness.owner.db.orm.public.Invitation.all()).toMatchObject([
        { expiresAt: recent },
      ]);
    });

    it('stops at the configured number of batches', async () => {
      vi.stubEnv('INVITATION_PURGE_RETENTION_DAYS', '1');
      vi.stubEnv('INVITATION_PURGE_BATCH_SIZE', '2');
      vi.stubEnv('INVITATION_PURGE_MAX_BATCHES', '2');
      await seedInvitations(Array.from({ length: 5 }, () => ({ expiresAt: ago(2 * DAY_MS) })));

      await expect(purge()).resolves.toBe(4);
    });
  });

  describe('schedule for organizations without a member', () => {
    const GRACE_MS = 3 * DAY_MS;
    const ABANDONED = generateId();
    const deletions = () => harness.owner.db.orm.public.OrganizationDeletion;
    const runNight = () =>
      harness.asSystem(async () => {
        await harness.execute(new ScheduleMemberlessDeletionsCommand());
        await harness.execute(new PurgeScheduledOrganizationsCommand());
      });
    const abandonedExists = async () =>
      (await harness.owner.db.orm.public.Organization.where({ id: ABANDONED }).first()) !== null;
    const deleteAfterOf = async (organizationId: string) =>
      (await deletions().where({ organizationId }).first())?.deleteAfter;

    beforeEach(async () => {
      vi.stubEnv('ORGANIZATION_DELETION_GRACE_DAYS', '3');
      const organizations = harness.owner.db.orm.public.Organization;
      await organizations.create({
        id: ABANDONED,
        name: 'Abandoned',
        slug: 'abandoned',
        createdAt: ago(DAY_MS + MINUTE_MS),
      });
      await organizations.where({ id: OTHER_ORG }).updateFirst({
        createdAt: ago(DAY_MS - MINUTE_MS),
      });
      await organizations.where({ id: ORG }).updateFirst({ createdAt: ago(2 * DAY_MS) });
      stubBatches();
    });

    afterEach(() => {
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
    });

    it('keeps an organization that loses its last member for the grace period', async () => {
      await storeMember(harness, { organizationId: ABANDONED, role: 'owner' });
      await harness.owner.db.orm.public.Member.where({
        organizationId: ABANDONED,
      }).deleteAndCount();
      const before = Date.now();

      await runNight();

      expect(await abandonedExists()).toBe(true);
      const scheduled = await deletions().all();
      expect(scheduled.map(({ organizationId }) => organizationId)).toEqual([ABANDONED]);
      const start = (scheduled[0]?.deleteAfter?.getTime() ?? 0) - GRACE_MS;
      expect(start).toBeGreaterThanOrEqual(before);
      expect(start).toBeLessThanOrEqual(Date.now());
      const events = (await harness.reportedEvents('organizations')).filter(
        ({ eventType }) => eventType === 'organizations.deletion_scheduled',
      );
      expect(events).toEqual([
        {
          eventType: 'organizations.deletion_scheduled',
          aggregateId: ABANDONED,
          organizationId: ABANDONED,
          payload: { deleteAfter: scheduled[0]?.deleteAfter?.toISOString() },
        },
      ]);
      expect(organizationDeletionScheduledPayloadSchema.safeParse(events[0]?.payload).success).toBe(
        true,
      );

      await deletions()
        .where({ organizationId: ABANDONED })
        .updateFirst({ deleteAfter: ago(MINUTE_MS) });
      await runNight();

      expect(await abandonedExists()).toBe(false);
    });

    it('does not move the date on a second run or report it again', async () => {
      await runNight();
      const first = await deleteAfterOf(ABANDONED);

      await runNight();

      expect(first).toBeInstanceOf(Date);
      expect(await deleteAfterOf(ABANDONED)).toEqual(first);
      const events = await harness.reportedEvents('organizations');
      expect(
        events.filter(({ eventType }) => eventType === 'organizations.deletion_scheduled'),
      ).toHaveLength(1);
    });

    it('keeps the date that a member confirmed before the last member left', async () => {
      const deleteAfter = ago(-7 * DAY_MS);
      await deletions().create({ organizationId: ABANDONED, deleteAfter });

      await runNight();

      expect(await deleteAfterOf(ABANDONED)).toEqual(deleteAfter);
    });

    it('continues in batches and warns at the limit of the run', async () => {
      stubBatches('2', '2');
      const warn = vi.spyOn(Logger.prototype, 'warn').mockReturnValue(undefined);
      const schedule = () =>
        harness.asSystem(() => harness.execute(new ScheduleMemberlessDeletionsCommand()));
      await harness.owner.db.orm.public.Organization.createAll(
        Array.from({ length: 4 }, (_, index) => ({
          name: 'Empty',
          slug: `empty-${index}`,
          createdAt: ago(2 * DAY_MS),
        })),
      );

      await expect(schedule()).resolves.toBe(4);
      expect(warn).toHaveBeenCalledTimes(1);

      await expect(schedule()).resolves.toBe(1);
      expect(warn).toHaveBeenCalledTimes(1);
    });

    it('replaces a request that nobody confirmed', async () => {
      await deletions().create({
        organizationId: ABANDONED,
        requesterId: OWNER,
        tokenHash: 'fixture',
        tokenExpiresAt: ago(-DAY_MS),
      });

      await runNight();

      expect(await deletions().where({ organizationId: ABANDONED }).first()).toMatchObject({
        requesterId: null,
        tokenHash: null,
        tokenExpiresAt: null,
        deleteAfter: expect.any(Date),
      });
    });
  });

  describe('purge of organizations with a scheduled deletion', () => {
    const purge = () =>
      harness.asSystem(() => harness.execute(new PurgeScheduledOrganizationsCommand()));
    const schedule = (organizationId: string, deleteAfter: Date) =>
      harness.owner.db.orm.public.OrganizationDeletion.create({ organizationId, deleteAfter });
    beforeEach(() => stubBatches());
    afterEach(() => {
      vi.unstubAllEnvs();
    });
    const organizationIds = async () =>
      (await harness.owner.db.orm.public.Organization.select('id').all()).map(({ id }) => id);

    it('deletes one whose time passed, also with other members and owners', async () => {
      await storeMember(harness, { role: 'owner' });
      await storeMember(harness);
      await schedule(ORG, ago(MINUTE_MS));
      await schedule(OTHER_ORG, ago(-MINUTE_MS));

      await expect(purge()).resolves.toBe(1);

      expect(await organizationIds()).toEqual([OTHER_ORG]);
      expect(await harness.owner.db.orm.public.Member.all()).toEqual([]);
      const events = await harness.reportedEvents('organizations');
      const names = events.map(({ eventType }) => eventType);
      expect(names.filter((name) => name === 'organizations.deleted')).toHaveLength(1);
      expect(names).not.toContain('organizations.member_removed');
    });

    it('keeps one whose deletion nobody confirmed', async () => {
      await harness.owner.db.orm.public.OrganizationDeletion.create({
        organizationId: ORG,
        requesterId: OWNER,
        tokenHash: 'fixture',
        tokenExpiresAt: ago(DAY_MS),
      });

      await expect(purge()).resolves.toBe(0);
    });

    describe('when one organization cannot be deleted', () => {
      beforeEach(async () => {
        await harness.sql(`
          CREATE FUNCTION fixture_refuse() RETURNS trigger LANGUAGE plpgsql AS $$
          BEGIN RAISE EXCEPTION 'fixture failure'; END $$`);
        await harness.sql(`
          CREATE TRIGGER fixture_refuse BEFORE DELETE ON organizations
          FOR EACH ROW WHEN (OLD.id = '${ORG}') EXECUTE FUNCTION fixture_refuse()`);
      });

      afterEach(async () => {
        await harness.sql('DROP FUNCTION fixture_refuse CASCADE');
        vi.restoreAllMocks();
      });

      it('deletes the later ones, tries the failed one one time and rejects', async () => {
        const error = vi.spyOn(Logger.prototype, 'error').mockReturnValue(undefined);
        await schedule(ORG, ago(2 * MINUTE_MS));
        await schedule(OTHER_ORG, ago(MINUTE_MS));

        await expect(purge()).rejects.toThrow('fixture failure');

        expect(await organizationIds()).toEqual([ORG]);
        const failures = error.mock.calls.filter(
          ([fields]) => (fields as { organizationId?: string }).organizationId === ORG,
        );
        expect(failures).toHaveLength(1);
      });

      it.each([
        ['with another time', 2 * MINUTE_MS],
        ['with the same time', MINUTE_MS],
      ])('continues after a full batch of failures %s', async (_, age) => {
        stubBatches('1', '10');
        vi.spyOn(Logger.prototype, 'error').mockReturnValue(undefined);
        await schedule(ORG, ago(age));
        const { deleteAfter } = await harness.owner.db.orm.public.OrganizationDeletion.where({
          organizationId: ORG,
        }).firstOrThrow();
        await schedule(OTHER_ORG, age === MINUTE_MS && deleteAfter ? deleteAfter : ago(MINUTE_MS));

        await expect(purge()).rejects.toThrow('fixture failure');

        expect(await organizationIds()).toEqual([ORG]);
      });

      it('warns at the limit of the run', async () => {
        stubBatches('1', '1');
        vi.spyOn(Logger.prototype, 'error').mockReturnValue(undefined);
        const warn = vi.spyOn(Logger.prototype, 'warn').mockReturnValue(undefined);
        await schedule(ORG, ago(2 * MINUTE_MS));
        await schedule(OTHER_ORG, ago(MINUTE_MS));

        await expect(purge()).rejects.toThrow('fixture failure');

        expect(await organizationIds()).toHaveLength(2);
        expect(warn).toHaveBeenCalledTimes(1);
      });
    });

    it('deletes nothing when a member cancels first', async () => {
      await schedule(ORG, ago(MINUTE_MS));

      const purged = harness.loseRaceTo(
        () =>
          harness.owner
            .writeTarget()
            .orm.public.OrganizationDeletion.where({ organizationId: ORG })
            .deleteFirst(),
        purge,
      );

      await expect(purged).resolves.toBe(0);
      expect(await organizationIds()).toContain(ORG);
    });

    it('deletes nothing when a member schedules a later date first', async () => {
      await schedule(ORG, ago(MINUTE_MS));

      const purged = harness.loseRaceTo(
        () =>
          harness.owner
            .writeTarget()
            .orm.public.OrganizationDeletion.where({ organizationId: ORG })
            .updateFirst({ deleteAfter: ago(-DAY_MS) }),
        purge,
      );

      await expect(purged).resolves.toBe(0);
      expect(await organizationIds()).toContain(ORG);
    });
  });
});
