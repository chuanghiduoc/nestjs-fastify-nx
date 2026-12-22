import { describe, expect, it, vi } from 'vitest';
import type { StoragePort } from '@nestjs-fastify-nx/infra/storage';
import type {
  DeletedFile,
  StoredFileMaintenanceRepositoryPort,
} from '../../domain/ports/stored-file-maintenance-repository.port';
import { readUploadRetention } from '../upload-retention';
import { PurgeDeletedUploadsHandler } from './purge-deleted-uploads';

const DELETED_AT = new Date('2026-07-01T00:00:00.000Z');
const PAGE: readonly DeletedFile[] = ['a', 'b'].map((id) => ({
  id,
  key: `${id}.png`,
  bucket: 'uploads',
  deletedAt: DELETED_AT,
}));

function setup() {
  const calls: string[] = [];
  const files = {
    findDeleted: vi
      .fn<StoredFileMaintenanceRepositoryPort['findDeleted']>()
      .mockResolvedValueOnce([...PAGE])
      .mockResolvedValue([]),
    remove: vi.fn<StoredFileMaintenanceRepositoryPort['remove']>(async (id) => {
      calls.push(`remove ${id}`);
    }),
  };
  const storage = {
    delete: vi.fn<StoragePort['delete']>(async (key) => {
      calls.push(`delete ${key}`);
    }),
  };
  const handler = new PurgeDeletedUploadsHandler(
    files as unknown as StoredFileMaintenanceRepositoryPort,
    storage as unknown as StoragePort,
    { ...readUploadRetention(), batchSize: PAGE.length },
  );
  return { calls, files, storage, handler };
}

describe('PurgeDeletedUploadsHandler', () => {
  it('releases each object before its row, so no object loses its only pointer', async () => {
    const { calls, handler } = setup();

    await expect(handler.execute()).resolves.toBe(2);

    expect(calls).toEqual(['delete a.png', 'remove a', 'delete b.png', 'remove b']);
  });

  it('keeps the row of an object it could not delete and goes on with the next one', async () => {
    const { files, storage, handler } = setup();
    storage.delete.mockRejectedValueOnce(new Error('s3 down'));

    await expect(handler.execute()).resolves.toBe(1);

    expect(files.remove.mock.calls).toEqual([['b']]);
  });

  it('stops when a whole page fails and resumes after it on the next run', async () => {
    const { files, storage, handler } = setup();
    storage.delete.mockRejectedValue(new Error('s3 down'));

    await expect(handler.execute()).resolves.toBe(0);
    expect(files.findDeleted).toHaveBeenCalledOnce();

    await handler.execute();
    expect(files.findDeleted.mock.calls[1][0].after).toEqual({ at: DELETED_AT, id: 'b' });
  });
});
