import { getQueueToken } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import type { Command } from '@nestjs/cqrs';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { OBJECT_EXPIRY_PORT, STORAGE_PORT } from '@nestjs-fastify-nx/core';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import { generateId, QUEUE_NAMES } from '@nestjs-fastify-nx/shared';
import { createModuleHarness, type ModuleHarness } from '@nestjs-fastify-nx/testing';
import { ExpireStagedUploadsCommand } from './application/commands/expire-staged-uploads';
import { PurgeDeletedUploadsCommand } from './application/commands/purge-deleted-uploads';
import { ReclaimOrphanedUploadsCommand } from './application/commands/reclaim-orphaned-uploads';
import { ReclaimStaleUploadsCommand } from './application/commands/reclaim-stale-uploads';
import { RecoverUploadVerificationsCommand } from './application/commands/recover-upload-verifications';
import {
  UPLOAD_VERIFICATION_DISPATCHER,
  type UploadVerificationRequest,
} from './application/ports/upload-verification.dispatcher';
import { UPLOAD_RETENTION, type UploadRetention } from './application/upload-retention';
import { STORED_FILE_STATUS } from './domain/stored-file-status';
import { InMemoryObjectStorage } from './testing/in-memory-object-storage';
import { fileRow, PNG, type StoredFileRow } from './testing/stored-file-rows';
import { UploadMaintenanceModule } from './upload.module';

const { FINALIZING, VERIFYING, READY, REJECTED } = STORED_FILE_STATUS;
const ORG = generateId();
const USER = generateId();
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const LONG_AGO = new Date('2020-01-01');
const RECOVERY_BATCH_SIZE = 100;
const RETENTION_ENV = [
  'STORED_FILE_CLEANUP_BATCH_SIZE',
  'STORED_FILE_PURGE_MAX_BATCHES',
  'STORED_FILE_FINALIZING_STALE_MINUTES',
  'STORED_FILE_VERIFYING_STALE_HOURS',
  'STORED_FILE_REJECTED_RETAIN_HOURS',
  'STORED_FILE_ORPHAN_GRACE_MINUTES',
  'STORED_FILE_PURGE_AFTER_DAYS',
  'STORAGE_ORPHAN_EXPIRY_DAYS',
];

const ago = (ms: number) => new Date(Date.now() - ms);

describe('upload maintenance', () => {
  let harness: ModuleHarness<PrismaService>;
  let retention: UploadRetention;
  let defaults: UploadRetention;
  const storage = new InMemoryObjectStorage();
  const dispatched: UploadVerificationRequest[] = [];
  const verification = {
    dispatch: async (request: UploadVerificationRequest) => void dispatched.push(request),
  };

  beforeAll(async () => {
    for (const name of RETENTION_ENV) vi.stubEnv(name, '');
    harness = await createModuleHarness({
      imports: [UploadMaintenanceModule],
      prisma: PrismaService,
      role: 'scheduler',
      overrides: [
        { provide: STORAGE_PORT, useValue: storage },
        { provide: OBJECT_EXPIRY_PORT, useValue: storage },
        { provide: UPLOAD_VERIFICATION_DISPATCHER, useValue: verification },
        { provide: getQueueToken(QUEUE_NAMES.UPLOAD_VERIFICATION), useValue: {} },
      ],
    });
    retention = harness.module.get<UploadRetention>(UPLOAD_RETENTION);
    defaults = { ...retention };
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await harness?.close();
  });

  const run = <R>(command: Command<R>) => harness.asSystem(() => harness.execute(command));
  const reclaimStale = () => run(new ReclaimStaleUploadsCommand());
  const reclaimOrphaned = () => run(new ReclaimOrphanedUploadsCommand());
  const purgeDeleted = () => run(new PurgeDeletedUploadsCommand());
  const recover = () => run(new RecoverUploadVerificationsCommand());

  async function restartScansOnEmptyTables(): Promise<void> {
    await reclaimStale();
    await reclaimOrphaned();
    await purgeDeleted();
    await recover();
  }

  beforeEach(async () => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    Object.assign(retention, defaults);
    dispatched.length = 0;
    storage.clear();
    await harness.reset();
    await restartScansOnEmptyTables();
    await harness.owner.db.orm.public.User.create({
      id: USER,
      name: 'Uploader',
      email: 'uploader@test.local',
    });
    await harness.owner.db.orm.public.Organization.create({
      id: ORG,
      name: 'First',
      slug: 'first',
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function seed(values: Partial<StoredFileRow> = {}): Promise<StoredFileRow> {
    const file = fileRow({
      organizationId: ORG,
      userId: USER,
      updatedAt: LONG_AGO,
      ...values,
    });
    await harness.owner.db.orm.public.StoredFile.create(file);
    storage.put(file.key, PNG);
    return file;
  }
  async function seedWithoutObject(values: Partial<StoredFileRow>): Promise<StoredFileRow> {
    const file = await seed(values);
    await storage.delete(file.key);
    return file;
  }
  const storedFile = (id: string) => harness.owner.db.orm.public.StoredFile.where({ id }).first();
  async function expectOnly(kept: readonly StoredFileRow[]): Promise<void> {
    const rows = await harness.owner.db.orm.public.StoredFile.select('id').all();
    expect(rows.map(({ id }) => id).sort()).toEqual(kept.map(({ id }) => id).sort());
  }

  describe('stale uploads', () => {
    it('are removed after the age limit of their status', async () => {
      const kept = [
        await seed({ status: REJECTED, updatedAt: ago(72 * HOUR_MS - MINUTE_MS) }),
        await seed({ status: FINALIZING, updatedAt: ago(89 * MINUTE_MS) }),
        await seedWithoutObject({ status: VERIFYING, updatedAt: ago(24 * HOUR_MS - MINUTE_MS) }),
        await seed({ status: READY }),
      ];
      await seed({ status: REJECTED, updatedAt: ago(72 * HOUR_MS + MINUTE_MS) });
      await seed({ status: FINALIZING, updatedAt: ago(91 * MINUTE_MS) });
      await seedWithoutObject({ status: VERIFYING, updatedAt: ago(24 * HOUR_MS + MINUTE_MS) });

      await reclaimStale();

      await expectOnly(kept);
      const [rejected, finalizing, , ready] = kept;
      expect(storage.keys()).toEqual([rejected.key, finalizing.key, ready.key].sort());
    });

    it('that the user deleted stay for the purge, except rejected files', async () => {
      const deletedAt = new Date();
      const kept = [
        await seed({ status: FINALIZING, deletedAt }),
        await seedWithoutObject({ status: VERIFYING, deletedAt }),
      ];
      await seed({ status: REJECTED, deletedAt });

      await reclaimStale();

      await expectOnly(kept);
    });

    it('that the user deleted take no place in a batch', async () => {
      Object.assign(retention, { batchSize: 1 });
      const deleted = await seed({ status: FINALIZING, deletedAt: new Date() });
      await seed({ status: FINALIZING, updatedAt: new Date(+LONG_AGO + 1) });

      await reclaimStale();

      await expectOnly([deleted]);
    });

    it('stay while their object waits for the scan', async () => {
      const waiting = await seed({ status: VERIFYING });

      await reclaimStale();

      await expectOnly([waiting]);
      expect(storage.keys()).toEqual([waiting.key]);
    });

    it('are removed without a check of the object after a rejection', async () => {
      await seed({ status: REJECTED });
      vi.spyOn(storage, 'head').mockRejectedValue(new Error('storage unavailable'));

      await reclaimStale();

      await expectOnly([]);
      expect(storage.keys()).toEqual([]);
    });

    it('stay when their object cannot be checked', async () => {
      const file = await seed({ status: FINALIZING });
      vi.spyOn(storage, 'head').mockRejectedValue(new Error('storage unavailable'));

      await reclaimStale();

      expect(await storedFile(file.id)).toMatchObject({ status: FINALIZING });
      expect(storage.keys()).toEqual([file.key]);
    });

    it.each([
      { status: FINALIZING, data: { deletedAt: new Date(), updatedAt: LONG_AGO } },
      { status: VERIFYING, data: { deletedAt: new Date(), updatedAt: LONG_AGO } },
      { status: FINALIZING, data: { status: READY, updatedAt: LONG_AGO } },
      { status: FINALIZING, data: { updatedAt: new Date() } },
    ])('stay when a $status file changes to $data during the check', async ({ status, data }) => {
      const file = await seed({ status });
      vi.spyOn(storage, 'head').mockImplementationOnce(async () => {
        await harness.owner.db.orm.public.StoredFile.where({ id: file.id }).updateFirst(data);
        return null;
      });

      await reclaimStale();

      expect(await storedFile(file.id)).toMatchObject({ status, ...data });
      expect(storage.keys()).toEqual([file.key]);
    });

    it('are rejected before their object goes, and stay while the object stays', async () => {
      const first = await seed({ status: FINALIZING });
      await seed({ status: FINALIZING, updatedAt: new Date(+LONG_AGO + 1) });
      vi.spyOn(storage, 'delete').mockRejectedValueOnce(new Error('storage unavailable'));

      await reclaimStale();

      await expectOnly([first]);
      expect(await storedFile(first.id)).toMatchObject({
        status: REJECTED,
        failureReason: 'Lifecycle cleanup',
      });
      expect(storage.keys()).toEqual([first.key]);
    });

    it('keep the reason of their rejection', async () => {
      const { id } = await seed({ status: REJECTED });
      const failureReason = 'Malware scan rejected the object';
      await harness.owner.db.orm.public.StoredFile.where({ id }).updateFirst({
        failureReason,
        updatedAt: LONG_AGO,
      });
      vi.spyOn(storage, 'delete').mockRejectedValueOnce(new Error('storage unavailable'));

      await reclaimStale();

      expect(await storedFile(id)).toMatchObject({ failureReason });
    });

    it('are found behind a full page of files that stay', async () => {
      Object.assign(retention, { batchSize: 2 });
      const kept = [await seed({ status: VERIFYING }), await seed({ status: VERIFYING })];
      await seedWithoutObject({ status: VERIFYING, updatedAt: new Date(+LONG_AGO + 1) });

      await reclaimStale();
      await expect(
        harness.owner.db.orm.public.StoredFile.aggregate((rows) => ({ total: rows.count() })).then(
          ({ total }) => total,
        ),
      ).resolves.toBe(3);
      await reclaimStale();

      await expectOnly(kept);
    });
  });

  describe('orphaned uploads', () => {
    it('stay in their organization when their uploader is gone', async () => {
      const kept = [
        await seed({ userId: generateId() }),
        await seed({ userId: generateId(), updatedAt: new Date() }),
      ];

      await reclaimOrphaned();

      await expectOnly(kept);
      expect(await storedFile(kept[0].id)).toMatchObject({ status: READY, deletedAt: null });
      expect(storage.keys()).toEqual(kept.map(({ key }) => key).sort());
    });

    it('of a deleted organization are removed after the grace period', async () => {
      const organizationId = generateId();
      const kept = [await seed(), await seed({ organizationId, updatedAt: ago(59 * MINUTE_MS) })];
      const updatedAt = ago(61 * MINUTE_MS);
      await seed({ organizationId, updatedAt });
      await seed({ organizationId, updatedAt, deletedAt: new Date() });
      await seed({ organizationId, updatedAt, userId: generateId() });

      await reclaimOrphaned();

      await expectOnly(kept);
      expect(storage.keys()).toEqual(kept.map(({ key }) => key).sort());
    });

    describe('of a deleted organization', () => {
      const organizationId = generateId();
      const seedWaiting = async () => [
        await seed({ status: VERIFYING, organizationId }),
        await seed({ status: VERIFYING, organizationId }),
      ];
      const seedRemovable = () => seed({ updatedAt: new Date(+LONG_AGO + 1), organizationId });

      it('are removed page by page in one run', async () => {
        Object.assign(retention, { batchSize: 2 });
        const waiting = await seedWaiting();
        for (let count = 0; count < 5; count++) await seedRemovable();

        await reclaimOrphaned();

        await expectOnly(waiting);
      });

      it('continue in the next run after the page limit', async () => {
        Object.assign(retention, { batchSize: 2, purgeMaxBatches: 1 });
        const waiting = await seedWaiting();
        const removable = await seedRemovable();

        await reclaimOrphaned();
        await expectOnly([...waiting, removable]);
        await reclaimOrphaned();

        await expectOnly(waiting);
      });
    });
  });

  describe('deleted uploads', () => {
    it('are purged after the recovery period', async () => {
      Object.assign(retention, { batchSize: 2 });
      const kept = [await seed({ deletedAt: ago(30 * DAY_MS - MINUTE_MS) }), await seed()];
      await seed({ deletedAt: ago(30 * DAY_MS + MINUTE_MS) });
      await seed({ status: VERIFYING, deletedAt: ago(31 * DAY_MS) });
      await seed({ deletedAt: ago(32 * DAY_MS) });

      await expect(purgeDeleted()).resolves.toBe(3);

      await expectOnly(kept);
      expect(storage.keys()).toEqual(kept.map(({ key }) => key).sort());
    });

    it('stay while their object stays', async () => {
      const first = await seed({ deletedAt: LONG_AGO });
      await seed({ deletedAt: new Date(+LONG_AGO + 1) });
      vi.spyOn(storage, 'delete').mockRejectedValueOnce(new Error('storage unavailable'));

      await expect(purgeDeleted()).resolves.toBe(1);

      await expectOnly([first]);
      expect(storage.keys()).toEqual([first.key]);
    });

    it('stop the run when a full page fails and continue after it in the next run', async () => {
      Object.assign(retention, { batchSize: 2 });
      const failed = [await seed({ deletedAt: LONG_AGO }), await seed({ deletedAt: LONG_AGO })];
      const next = await seed({ deletedAt: new Date(+LONG_AGO + 1) });
      const remove = vi.spyOn(storage, 'delete').mockRejectedValue(new Error('unavailable'));

      await expect(purgeDeleted()).resolves.toBe(0);
      await expectOnly([...failed, next]);
      remove.mockRestore();

      await expect(purgeDeleted()).resolves.toBe(1);
      await expectOnly(failed);
      await expect(purgeDeleted()).resolves.toBe(2);
    });

    it('wait for the next run after the page limit', async () => {
      Object.assign(retention, { batchSize: 1, purgeMaxBatches: 2 });
      for (let count = 0; count < 3; count++) await seed({ deletedAt: LONG_AGO });

      await expect(purgeDeleted()).resolves.toBe(2);
    });
  });

  describe('interrupted verifications', () => {
    it('are started again after the grace period', async () => {
      const waiting = await seed({ status: VERIFYING, updatedAt: ago(31_000) });
      await seed({ status: VERIFYING, updatedAt: ago(25_000) });
      await seed({ status: VERIFYING, deletedAt: new Date() });
      await seed({ status: FINALIZING });
      await seed({ status: READY });

      await recover();

      expect(dispatched).toEqual([
        {
          organizationId: ORG,
          key: waiting.key,
          bucket: waiting.bucket,
          declaredContentType: 'image/png',
        },
      ]);
    });

    it('continue after a full page, then start from the first file', async () => {
      const keys: string[] = [];
      for (let index = 0; index <= RECOVERY_BATCH_SIZE; index++) {
        const updatedAt = new Date(+LONG_AGO + index);
        keys.push((await seed({ status: VERIFYING, updatedAt })).key);
      }

      await recover();
      await recover();
      await recover();

      expect(dispatched.map(({ key }) => key)).toEqual([
        ...keys,
        ...keys.slice(0, RECOVERY_BATCH_SIZE),
      ]);
    });

    it('continue at the file that the queue refused', async () => {
      await seed({ status: VERIFYING });
      const second = await seed({ status: VERIFYING, updatedAt: new Date(+LONG_AGO + 1) });
      const { dispatch } = verification;
      vi.spyOn(verification, 'dispatch')
        .mockImplementationOnce(dispatch)
        .mockRejectedValueOnce(new Error('queue unavailable'));

      await expect(recover()).rejects.toThrow('queue unavailable');
      dispatched.length = 0;
      await recover();

      expect(dispatched.map(({ key }) => key)).toEqual([second.key]);
    });
  });

  it('expires staged objects that nobody confirmed in one day', async () => {
    const recent = storage.put('uploads/recent.png', PNG, { storedAt: ago(23 * HOUR_MS) });
    storage.put('uploads/old.png', PNG, { storedAt: ago(25 * HOUR_MS) });
    const published = storage.put('files/old.png', PNG, { storedAt: LONG_AGO });

    await run(new ExpireStagedUploadsCommand());

    expect(storage.keys()).toEqual([published, recent].sort());
  });
});
