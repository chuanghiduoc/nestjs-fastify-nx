import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import { generateId } from '@nestjs-fastify-nx/shared';
import {
  createMigratedTestDatabase,
  DatabaseCleaner,
  systemScoped,
  type TestDatabase,
} from '@nestjs-fastify-nx/testing';
import type { StoragePort } from '@nestjs-fastify-nx/core';
import { PurgeDeletedUploadsHandler } from '../../application/commands/purge-deleted-uploads';
import { ReclaimOrphanedUploadsHandler } from '../../application/commands/reclaim-orphaned-uploads';
import { ReclaimStaleUploadsHandler } from '../../application/commands/reclaim-stale-uploads';
import { RecoverUploadVerificationsHandler } from '../../application/commands/recover-upload-verifications';
import type { UploadVerificationRequest } from '../../application/ports/upload-verification.dispatcher';
import { StoredFileReclaimerService } from '../../application/stored-file-reclaimer.service';
import { readUploadRetention } from '../../application/upload-retention';
import { PrismaStoredFileMaintenanceRepository } from './prisma-stored-file-maintenance.repository';
import { STORED_FILE_STATUS, type StoredFileStatus } from '../../domain/stored-file-status';

const { FINALIZING, VERIFYING, READY, REJECTED } = STORED_FILE_STATUS;
const USER_ID = '019dd1a5-9235-70db-8d57-540800000102';
const ORGANIZATION_ID = '019dd1a5-9235-70db-8d57-540800000101';
const STALE_AT = new Date('2000-01-01T00:00:00.000Z');
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const RETENTION_ENV = [
  'STORED_FILE_CLEANUP_BATCH_SIZE',
  'STORED_FILE_PURGE_MAX_BATCHES',
  'STORED_FILE_FINALIZING_STALE_MINUTES',
  'STORED_FILE_VERIFYING_STALE_HOURS',
  'STORED_FILE_REJECTED_RETAIN_HOURS',
  'STORED_FILE_ORPHAN_GRACE_MINUTES',
  'STORED_FILE_PURGE_AFTER_DAYS',
];

function storedFile(status: StoredFileStatus, deletedAt: Date | null) {
  const id = generateId();
  return {
    id,
    organizationId: ORGANIZATION_ID,
    userId: USER_ID,
    sourceKey: `uploads/${USER_ID}/${id}.png`,
    key: `files/${USER_ID}/${id}.png`,
    bucket: 'uploads',
    contentType: 'image/png',
    size: 1,
    etag: `etag-${id}`,
    status,
    deletedAt,
    updatedAt: STALE_AT,
  };
}

function ago(ms: number): Date {
  return new Date(Date.now() - ms);
}

describe('PrismaStoredFileMaintenanceRepository (integration)', () => {
  let database: TestDatabase;
  let prisma: PrismaService;
  let cleaner: DatabaseCleaner;

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    vi.stubEnv('DATABASE_URL', database.url);
    for (const name of RETENTION_ENV) vi.stubEnv(name, '');
    prisma = new PrismaService();
    await prisma.onModuleInit();
    cleaner = new DatabaseCleaner(prisma.db);
  }, 90_000);

  beforeEach(() => cleaner.truncateAll());

  afterAll(async () => {
    try {
      await prisma?.onApplicationShutdown();
    } finally {
      vi.unstubAllEnvs();
      await database?.drop();
    }
  });

  function setup(overrides: { batchSize?: number; purgeMaxBatches?: number } = {}) {
    const storage = {
      head: vi.fn<StoragePort['head']>().mockResolvedValue(null),
      delete: vi.fn<StoragePort['delete']>().mockResolvedValue(undefined),
    };
    const files = systemScoped(prisma, new PrismaStoredFileMaintenanceRepository(prisma));
    const retention = { ...readUploadRetention(), ...overrides };
    const storagePort = storage as unknown as StoragePort;
    const reclaimer = new StoredFileReclaimerService(files, storagePort);
    return { storage, files, retention, storagePort, reclaimer };
  }

  async function remainingIds(): Promise<string[]> {
    const rows = await prisma.db.storedFile.findMany({ select: { id: true } });
    return rows.map(({ id }) => id).sort();
  }

  function idsOf(files: readonly { id: string }[]): string[] {
    return files.map(({ id }) => id).sort();
  }

  describe('stale uploads', () => {
    it('keeps soft-deleted pending rows but purges stale live pending rows and both rejected rows', async () => {
      const deletedAt = new Date();
      const retained = [storedFile(FINALIZING, deletedAt), storedFile(VERIFYING, deletedAt)];
      const purged = [
        storedFile(FINALIZING, null),
        storedFile(VERIFYING, null),
        storedFile(REJECTED, null),
        storedFile(REJECTED, deletedAt),
      ];
      await prisma.db.storedFile.createMany({ data: [...retained, ...purged] });
      const { storage, files, retention, reclaimer } = setup();

      await new ReclaimStaleUploadsHandler(files, reclaimer, retention).execute();

      const rows = await prisma.db.storedFile.findMany({
        select: { id: true, status: true, deletedAt: true, updatedAt: true },
        orderBy: { status: 'asc' },
      });
      expect(rows).toEqual(
        retained.map(({ id, status, deletedAt, updatedAt }) => ({
          id,
          status,
          deletedAt,
          updatedAt,
        })),
      );
      expect(storage.head.mock.calls.map(([key]) => key).sort()).toEqual(
        purged
          .filter(({ status }) => status !== REJECTED)
          .map(({ key }) => key)
          .sort(),
      );
      expect(storage.delete.mock.calls.map(([key]) => key).sort()).toEqual(
        purged.map(({ key }) => key).sort(),
      );
    });

    it('waits for the age limit of each status', async () => {
      const at = (status: StoredFileStatus, ageMs: number) => ({
        ...storedFile(status, null),
        updatedAt: ago(ageMs),
      });
      const kept = [
        at(REJECTED, 72 * HOUR_MS - MINUTE_MS),
        at(FINALIZING, 90 * MINUTE_MS - MINUTE_MS),
        at(VERIFYING, 24 * HOUR_MS - MINUTE_MS),
        at(READY, 365 * DAY_MS),
      ];
      const purged = [
        at(REJECTED, 72 * HOUR_MS + MINUTE_MS),
        at(FINALIZING, 90 * MINUTE_MS + MINUTE_MS),
        at(VERIFYING, 24 * HOUR_MS + MINUTE_MS),
      ];
      await prisma.db.storedFile.createMany({ data: [...kept, ...purged] });
      const { files, retention, reclaimer } = setup();

      await new ReclaimStaleUploadsHandler(files, reclaimer, retention).execute();

      expect(await remainingIds()).toEqual(idsOf(kept));
    });

    it('reaches a file without an object behind a full batch of kept files', async () => {
      const kept = [storedFile(VERIFYING, null), storedFile(VERIFYING, null)];
      const missing = { ...storedFile(VERIFYING, null), updatedAt: new Date(+STALE_AT + 1_000) };
      await prisma.db.storedFile.createMany({ data: [...kept, missing] });
      const { storage, files, retention, reclaimer } = setup({ batchSize: 2 });
      storage.head.mockImplementation(async (key) =>
        key === missing.key
          ? null
          : { contentType: 'image/png', size: 1, bucket: 'uploads', etag: 'etag' },
      );
      const handler = new ReclaimStaleUploadsHandler(files, reclaimer, retention);

      await handler.execute();
      await handler.execute();

      expect(await remainingIds()).toEqual(idsOf(kept));
      expect(storage.delete).toHaveBeenCalledExactlyOnceWith(missing.key, 'uploads');
    });

    it.each([FINALIZING, VERIFYING])('rechecks deletion when claiming a %s row', async (status) => {
      const file = storedFile(status, null);
      await prisma.db.storedFile.create({ data: file });
      const deletedAt = new Date();
      const { storage, files, retention, reclaimer } = setup();
      storage.head.mockImplementationOnce(async () => {
        await prisma.db.storedFile.update({
          where: { id: file.id },
          data: { deletedAt, updatedAt: STALE_AT },
        });
        return null;
      });

      await new ReclaimStaleUploadsHandler(files, reclaimer, retention).execute();

      expect(storage.head).toHaveBeenCalledOnce();
      expect(storage.delete).not.toHaveBeenCalled();
      await expect(
        prisma.db.storedFile.findUnique({ where: { id: file.id } }),
      ).resolves.toMatchObject({ status, deletedAt, updatedAt: STALE_AT });
    });
  });

  describe('orphaned uploads', () => {
    it('reclaims files without a user or an organization once the grace period ends', async () => {
      await prisma.db.user.create({
        data: { id: USER_ID, name: 'Uploader', email: 'uploader@orphans.local' },
      });
      await prisma.db.organization.create({
        data: { id: ORGANIZATION_ID, name: 'Orphans', slug: 'orphans' },
      });
      const owned = storedFile(READY, null);
      const withinGrace = {
        ...storedFile(READY, null),
        userId: generateId(),
        updatedAt: ago(59 * MINUTE_MS),
      };
      const withoutUser = {
        ...storedFile(READY, null),
        userId: generateId(),
        updatedAt: ago(61 * MINUTE_MS),
      };
      const withoutOrganization = {
        ...storedFile(READY, new Date()),
        organizationId: generateId(),
        updatedAt: ago(61 * MINUTE_MS),
      };
      await prisma.db.storedFile.createMany({
        data: [owned, withinGrace, withoutUser, withoutOrganization],
      });
      const { storage, files, retention, reclaimer } = setup();

      await new ReclaimOrphanedUploadsHandler(files, reclaimer, retention).execute();

      expect(await remainingIds()).toEqual(idsOf([owned, withinGrace]));
      expect(storage.delete.mock.calls.map(([key]) => key)).toEqual([
        withoutUser.key,
        withoutOrganization.key,
      ]);
    });

    describe.each(['user', 'organization'] as const)('of a deleted %s', (deletedOwner) => {
      const waitingObject = { contentType: 'image/png', size: 1, bucket: 'uploads', etag: 'etag' };

      function orphan(status: StoredFileStatus, updatedAt: Date) {
        const owner =
          deletedOwner === 'user' ? { userId: generateId() } : { organizationId: generateId() };
        return { ...storedFile(status, null), ...owner, updatedAt };
      }

      beforeEach(async () => {
        await prisma.db.user.create({
          data: { id: USER_ID, name: 'Uploader', email: 'uploader@orphans.local' },
        });
        await prisma.db.organization.create({
          data: { id: ORGANIZATION_ID, name: 'Orphans', slug: 'orphans' },
        });
      });

      it('reclaims every page in one run and steps over a page that waits for a scan', async () => {
        const waiting = [orphan(VERIFYING, STALE_AT), orphan(VERIFYING, STALE_AT)];
        const later = new Date(+STALE_AT + 1_000);
        const removable = Array.from({ length: 5 }, () => orphan(READY, later));
        await prisma.db.storedFile.createMany({ data: [...waiting, ...removable] });
        const { storage, files, retention, reclaimer } = setup({ batchSize: 2 });
        storage.head.mockResolvedValue(waitingObject);

        await new ReclaimOrphanedUploadsHandler(files, reclaimer, retention).execute();

        expect(await remainingIds()).toEqual(idsOf(waiting));
      });

      it('stops at the page limit and continues there in the next run', async () => {
        const waiting = [orphan(VERIFYING, STALE_AT), orphan(VERIFYING, STALE_AT)];
        const removable = orphan(READY, new Date(+STALE_AT + 1_000));
        await prisma.db.storedFile.createMany({ data: [...waiting, removable] });
        const { storage, files, retention, reclaimer } = setup({
          batchSize: 2,
          purgeMaxBatches: 1,
        });
        storage.head.mockResolvedValue(waitingObject);
        const handler = new ReclaimOrphanedUploadsHandler(files, reclaimer, retention);

        await handler.execute();
        const afterFirstRun = await remainingIds();
        await handler.execute();

        expect(afterFirstRun).toEqual(idsOf([...waiting, removable]));
        expect(await remainingIds()).toEqual(idsOf(waiting));
      });
    });
  });

  describe('deleted uploads', () => {
    it('purges a soft-deleted file only after the recovery window', async () => {
      const recoverable = storedFile(READY, ago(30 * DAY_MS - MINUTE_MS));
      const live = storedFile(READY, null);
      const expired = [
        storedFile(READY, ago(30 * DAY_MS + MINUTE_MS)),
        storedFile(VERIFYING, ago(31 * DAY_MS)),
        storedFile(READY, ago(32 * DAY_MS)),
      ];
      await prisma.db.storedFile.createMany({ data: [recoverable, live, ...expired] });
      const { files, retention, storagePort } = setup({ batchSize: 2 });

      await expect(
        new PurgeDeletedUploadsHandler(files, storagePort, retention).execute(),
      ).resolves.toBe(expired.length);

      expect(await remainingIds()).toEqual(idsOf([recoverable, live]));
    });
  });

  describe('interrupted verifications', () => {
    it('dispatches only live files that waited longer than the grace period', async () => {
      const waiting = { ...storedFile(VERIFYING, null), updatedAt: ago(31_000) };
      await prisma.db.storedFile.createMany({
        data: [
          waiting,
          { ...storedFile(VERIFYING, null), updatedAt: ago(10_000) },
          storedFile(VERIFYING, new Date()),
          storedFile(FINALIZING, null),
          storedFile(READY, null),
        ],
      });
      const dispatched: UploadVerificationRequest[] = [];
      const dispatcher = {
        dispatch: (request: UploadVerificationRequest) => {
          dispatched.push(request);
          return Promise.resolve();
        },
      };

      await new RecoverUploadVerificationsHandler(setup().files, dispatcher).execute();

      expect(dispatched).toEqual([
        {
          organizationId: ORGANIZATION_ID,
          key: waiting.key,
          bucket: 'uploads',
          declaredContentType: 'image/png',
        },
      ]);
    });
  });
});
