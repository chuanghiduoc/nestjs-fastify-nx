import { describe, expect, it, vi } from 'vitest';
import type { StoragePort } from '@nestjs-fastify-nx/core';
import { generateId } from '@nestjs-fastify-nx/shared';
import { StoredFile } from '../domain/entities/stored-file.entity';
import { STORED_FILE_STATUS, type StoredFileStatus } from '../domain/stored-file-status';
import { UploadPublicationService } from './upload-publication.service';

function fileWithStatus(status: StoredFileStatus): StoredFile {
  const userId = generateId();
  return StoredFile.create({
    id: generateId(),
    organizationId: generateId(),
    userId,
    sourceKey: `uploads/${userId}/source.png`,
    key: `files/${userId}/final.png`,
    bucket: 'uploads',
    contentType: 'image/png',
    size: 8,
    etag: 'etag',
    status,
  });
}

describe('UploadPublicationService', () => {
  it('reads a file that waits for verification without adding a job to the queue', async () => {
    const verification = { dispatch: vi.fn() };
    const service = new UploadPublicationService({} as StoragePort, verification);
    const file = fileWithStatus(STORED_FILE_STATUS.VERIFYING);

    const result = await service.current(file);

    expect(result).toMatchObject({ id: file.id, status: STORED_FILE_STATUS.VERIFYING });
    expect(result.url).toBeUndefined();
    expect(verification.dispatch).not.toHaveBeenCalled();
  });

  it('accepts a ready file without a signed URL, because the response can be replayed', async () => {
    const storage = { getSignedUrl: vi.fn() };
    const service = new UploadPublicationService(storage as unknown as StoragePort, {
      dispatch: vi.fn(),
    });

    const result = await service.accepted(fileWithStatus(STORED_FILE_STATUS.READY));

    expect(result.status).toBe(STORED_FILE_STATUS.READY);
    expect(result.url).toBeUndefined();
    expect(storage.getSignedUrl).not.toHaveBeenCalled();
  });
});
