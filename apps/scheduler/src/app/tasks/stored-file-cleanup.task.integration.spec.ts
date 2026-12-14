import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import type { StoragePort } from '@nestjs-fastify-nx/infra/storage';
import { generateId, STORED_FILE_STATUS, type StoredFileStatus } from '@nestjs-fastify-nx/shared';
import { createMigratedTestDatabase, type TestDatabase } from '@nestjs-fastify-nx/testing';
import type { SchedulerLeaderService } from '../leadership/scheduler-leader.service';
import { StoredFileCleanupTask } from './stored-file-cleanup.task';

const { FINALIZING, VERIFYING, REJECTED } = STORED_FILE_STATUS;
const USER_ID = '019dd1a5-9235-70db-8d57-540800000102';
const ORGANIZATION_ID = '019dd1a5-9235-70db-8d57-540800000101';
const STALE_AT = new Date('2000-01-01T00:00:00.000Z');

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

describe('StoredFileCleanupTask stale upload cleanup (integration)', () => {
  let database: TestDatabase;
  let prisma: PrismaService;

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    vi.stubEnv('DATABASE_URL', database.url);
    prisma = new PrismaService();
    await prisma.onModuleInit();
  }, 90_000);

  beforeEach(async () => {
    await prisma.db.storedFile.deleteMany();
  });

  afterAll(async () => {
    try {
      await prisma?.onApplicationShutdown();
    } finally {
      vi.unstubAllEnvs();
      await database?.drop();
    }
  });

  function buildTask() {
    const storage = {
      head: vi.fn<StoragePort['head']>().mockResolvedValue(null),
      delete: vi.fn<StoragePort['delete']>().mockResolvedValue(undefined),
    };
    const task = new StoredFileCleanupTask(
      prisma,
      storage as unknown as StoragePort,
      { isLeader: () => true } as SchedulerLeaderService,
    );
    return { task, storage };
  }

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
    const { task, storage } = buildTask();

    await task.cleanup();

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

  it('reaches a file without an object behind a full batch of kept files', async () => {
    vi.stubEnv('STORED_FILE_CLEANUP_BATCH_SIZE', '2');
    const kept = [storedFile(VERIFYING, null), storedFile(VERIFYING, null)];
    const missing = { ...storedFile(VERIFYING, null), updatedAt: new Date(+STALE_AT + 1_000) };
    await prisma.db.storedFile.createMany({ data: [...kept, missing] });
    const { task, storage } = buildTask();
    storage.head.mockImplementation(async (key) =>
      key === missing.key
        ? null
        : { contentType: 'image/png', size: 1, bucket: 'uploads', etag: 'etag' },
    );

    await task.cleanup();
    await task.cleanup();

    const rows = await prisma.db.storedFile.findMany({ select: { id: true } });
    expect(rows.map(({ id }) => id).sort()).toEqual(kept.map(({ id }) => id).sort());
    expect(storage.delete).toHaveBeenCalledExactlyOnceWith(missing.key, 'uploads');
  });

  it.each([FINALIZING, VERIFYING])('rechecks deletion when claiming a %s row', async (status) => {
    const file = storedFile(status, null);
    await prisma.db.storedFile.create({ data: file });
    const deletedAt = new Date();
    const { task, storage } = buildTask();
    storage.head.mockImplementationOnce(async () => {
      await prisma.db.storedFile.update({
        where: { id: file.id },
        data: { deletedAt, updatedAt: STALE_AT },
      });
      return null;
    });

    await task.cleanup();

    expect(storage.head).toHaveBeenCalledOnce();
    expect(storage.delete).not.toHaveBeenCalled();
    await expect(
      prisma.db.storedFile.findUnique({ where: { id: file.id } }),
    ).resolves.toMatchObject({
      status,
      deletedAt,
      updatedAt: STALE_AT,
    });
  });
});
