import { describe, expect, it, vi } from 'vitest';
import type { StoragePort } from '@nestjs-fastify-nx/infra/storage';
import type {
  ReclaimableFile,
  StoredFileMaintenanceRepositoryPort,
} from '../../domain/ports/stored-file-maintenance-repository.port';
import { StoredFileReclaimerService } from '../stored-file-reclaimer.service';
import { readUploadRetention } from '../upload-retention';
import { ReclaimOrphanedUploadsHandler } from './reclaim-orphaned-uploads';
import { ReclaimStaleUploadsHandler } from './reclaim-stale-uploads';

type FindStale = StoredFileMaintenanceRepositoryPort['findStale'];
type FindOrphans = StoredFileMaintenanceRepositoryPort['findWithoutUser'];

const STORED_OBJECT = { contentType: 'image/png', size: 10, bucket: 'uploads', etag: 'e' };

function candidate(overrides: Partial<ReclaimableFile> = {}): ReclaimableFile {
  return {
    id: '019dd1a7-443a-7dd2-a546-2169d81d796a',
    key: 'files/user/file.png',
    bucket: 'uploads',
    status: 'VERIFYING',
    updatedAt: new Date('2026-07-01T00:00:00.000Z'),
    ...overrides,
  };
}

function setup(stale: readonly ReclaimableFile[] = []) {
  const calls: string[] = [];
  const files = {
    findStale: vi.fn<FindStale>(({ status }) =>
      Promise.resolve(stale.filter((file) => file.status === status)),
    ),
    findWithoutUser: vi.fn<FindOrphans>().mockResolvedValue([]),
    findWithoutOrganization: vi.fn<FindOrphans>().mockResolvedValue([]),
    claim: vi.fn<StoredFileMaintenanceRepositoryPort['claim']>(async ({ key }) => {
      calls.push(`claim ${key}`);
      return true;
    }),
    remove: vi.fn<StoredFileMaintenanceRepositoryPort['remove']>(async (id) => {
      calls.push(`remove ${id}`);
    }),
  };
  const storage = {
    head: vi.fn<StoragePort['head']>().mockResolvedValue(null),
    delete: vi.fn<StoragePort['delete']>(async (key) => {
      calls.push(`delete ${key}`);
    }),
  };
  const repository = files as unknown as StoredFileMaintenanceRepositoryPort;
  const reclaimer = new StoredFileReclaimerService(repository, storage as unknown as StoragePort);
  const retention = readUploadRetention();
  return {
    calls,
    files,
    storage,
    stale: new ReclaimStaleUploadsHandler(repository, reclaimer, retention),
    orphaned: new ReclaimOrphanedUploadsHandler(repository, reclaimer, retention),
  };
}

describe('ReclaimStaleUploadsHandler', () => {
  it('claims a stale row, then deletes its object, then its record', async () => {
    const file = candidate();
    const { calls, stale } = setup([file]);

    await stale.execute();

    expect(calls).toEqual([`claim ${file.key}`, `delete ${file.key}`, `remove ${file.id}`]);
  });

  it('does not delete when another process changed the row before it was claimed', async () => {
    const { files, storage, stale } = setup([candidate()]);
    files.claim.mockResolvedValue(false);

    await stale.execute();

    expect(storage.delete).not.toHaveBeenCalled();
    expect(files.remove).not.toHaveBeenCalled();
  });

  it('deletes a stale FINALIZING file instead of publishing it unverified', async () => {
    const file = candidate({ status: 'FINALIZING' });
    const { files, storage, stale } = setup([file]);
    storage.head.mockResolvedValue(STORED_OBJECT);

    await stale.execute();

    expect(storage.delete).toHaveBeenCalledWith(file.key, file.bucket);
    expect(files.remove).toHaveBeenCalledWith(file.id);
  });

  it('keeps a stale VERIFYING file whose object still exists', async () => {
    const { calls, storage, stale } = setup([candidate()]);
    storage.head.mockResolvedValue(STORED_OBJECT);

    await stale.execute();

    expect(calls).toEqual([]);
  });

  it('keeps a file when the check of its object fails', async () => {
    const { calls, storage, stale } = setup([candidate()]);
    storage.head.mockRejectedValue(new Error('S3 timeout'));

    await stale.execute();

    expect(calls).toEqual([]);
  });

  it('continues with the remaining scans when one scan fails', async () => {
    const file = candidate();
    const { files, storage, stale } = setup();
    files.findStale
      .mockRejectedValueOnce(new Error('REJECTED scan failed'))
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([file]);

    await stale.execute();

    expect(storage.delete).toHaveBeenCalledWith(file.key, file.bucket);
  });

  it('continues with the remaining files when one claim fails', async () => {
    const { files, storage, stale } = setup([
      candidate({ id: 'a', key: 'a.png' }),
      candidate({ id: 'b', key: 'b.png' }),
    ]);
    files.claim.mockRejectedValueOnce(new Error('connection reset'));

    await stale.execute();

    expect(storage.delete.mock.calls).toEqual([['b.png', 'uploads']]);
  });

  it('keeps the row when the object delete fails after the claim', async () => {
    const { files, storage, stale } = setup([candidate()]);
    storage.delete.mockRejectedValue(new Error('s3 down'));

    await stale.execute();

    expect(files.remove).not.toHaveBeenCalled();
  });
});

describe('ReclaimOrphanedUploadsHandler', () => {
  it('still scans for deleted organizations when the scan for deleted users fails', async () => {
    const file = candidate({ status: 'READY' });
    const { files, storage, orphaned } = setup();
    files.findWithoutUser.mockRejectedValue(new Error('scan failed'));
    files.findWithoutOrganization.mockResolvedValue([file]);

    await orphaned.execute();

    expect(storage.delete).toHaveBeenCalledWith(file.key, file.bucket);
  });
});
