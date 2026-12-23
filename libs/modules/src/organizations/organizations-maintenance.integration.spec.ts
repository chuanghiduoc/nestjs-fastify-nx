import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import { generateId } from '@nestjs-fastify-nx/shared';
import { createModuleHarness, type ModuleHarness } from '@nestjs-fastify-nx/testing';
import { PurgeExpiredInvitationsCommand } from './application/commands/purge-expired-invitations';
import { PurgeMemberlessOrganizationsCommand } from './application/commands/purge-memberless-organizations';
import { OrganizationsMaintenanceModule } from './organizations-maintenance.module';
import { ORG, ORGANIZATIONS, OTHER_ORG, OWNER, OWNER_ROW } from './testing/organization-rows';

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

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
    await harness.owner.db.organization.createMany({ data: ORGANIZATIONS });
    await harness.owner.db.member.create({ data: OWNER_ROW });
  });

  describe('purge of expired invitations', () => {
    const purge = () =>
      harness.asSystem(() => harness.execute(new PurgeExpiredInvitationsCommand()));
    const seedInvitations = (invitations: readonly { status?: string; expiresAt: Date }[]) =>
      harness.owner.db.invitation.createMany({
        data: invitations.map((invitation, index) => ({
          organizationId: ORG,
          inviterId: OWNER,
          email: `guest-${index}@test.local`,
          ...invitation,
        })),
      });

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

      expect(await harness.owner.db.invitation.findMany()).toMatchObject([{ expiresAt: recent }]);
    });

    it('stops at the configured number of batches', async () => {
      vi.stubEnv('INVITATION_PURGE_RETENTION_DAYS', '1');
      vi.stubEnv('INVITATION_PURGE_BATCH_SIZE', '2');
      vi.stubEnv('INVITATION_PURGE_MAX_BATCHES', '2');
      await seedInvitations(Array.from({ length: 5 }, () => ({ expiresAt: ago(2 * DAY_MS) })));

      await expect(purge()).resolves.toBe(4);
    });
  });

  it('deletes the organizations that have no member for one day', async () => {
    const { db } = harness.owner;
    const abandoned = generateId();
    await db.organization.create({
      data: {
        id: abandoned,
        name: 'Abandoned',
        slug: 'abandoned',
        createdAt: ago(DAY_MS + MINUTE_MS),
        teams: { create: { name: 'Platform' } },
      },
    });
    await db.organization.update({
      where: { id: OTHER_ORG },
      data: { createdAt: ago(DAY_MS - MINUTE_MS) },
    });
    await db.organization.update({ where: { id: ORG }, data: { createdAt: ago(2 * DAY_MS) } });

    await expect(
      harness.asSystem(() => harness.execute(new PurgeMemberlessOrganizationsCommand())),
    ).resolves.toBe(1);

    const remaining = await db.organization.findMany({ select: { id: true } });
    expect(remaining.map(({ id }) => id).sort()).toEqual([ORG, OTHER_ORG].sort());
  });
});
