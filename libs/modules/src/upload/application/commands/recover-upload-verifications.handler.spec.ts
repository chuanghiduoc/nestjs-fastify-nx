import { describe, expect, it, vi } from 'vitest';
import type {
  StoredFileMaintenanceRepositoryPort,
  UnverifiedFile,
} from '../../domain/ports/stored-file-maintenance-repository.port';
import type { UploadVerificationDispatcher } from '../ports/upload-verification.dispatcher';
import { RecoverUploadVerificationsHandler } from './recover-upload-verifications';

const PAGE_SIZE = 100;

function candidate(index: number): UnverifiedFile {
  return {
    id: `file-${index}`,
    organizationId: '01900000-0000-7000-8000-00000000a001',
    key: `files/user/${index}.png`,
    bucket: 'uploads',
    contentType: 'image/png',
    updatedAt: new Date(Date.UTC(2026, 8, 1, 0, 0, index)),
  };
}

function setup() {
  const findAwaitingVerification =
    vi.fn<StoredFileMaintenanceRepositoryPort['findAwaitingVerification']>();
  const dispatch = vi.fn<UploadVerificationDispatcher['dispatch']>().mockResolvedValue(undefined);
  const handler = new RecoverUploadVerificationsHandler(
    { findAwaitingVerification } as unknown as StoredFileMaintenanceRepositoryPort,
    { dispatch },
  );
  const positions = () => findAwaitingVerification.mock.calls.map(([{ after }]) => after.id);
  return { findAwaitingVerification, dispatch, handler, positions };
}

describe('RecoverUploadVerificationsHandler', () => {
  it('advances beyond a full page of files, then restarts its scan', async () => {
    const { findAwaitingVerification, handler, positions } = setup();
    findAwaitingVerification
      .mockResolvedValueOnce(Array.from({ length: PAGE_SIZE }, (_, index) => candidate(index)))
      .mockResolvedValue([]);

    await handler.execute();
    await handler.execute();
    await handler.execute();

    const [start, second, third] = positions();
    expect(second).toBe(`file-${PAGE_SIZE - 1}`);
    expect(third).toBe(start);
  });

  it('resumes at the file whose dispatch failed', async () => {
    const { findAwaitingVerification, dispatch, handler, positions } = setup();
    findAwaitingVerification.mockResolvedValue([candidate(1), candidate(2)]);
    dispatch.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('redis unavailable'));

    await expect(handler.execute()).rejects.toThrow('redis unavailable');
    await handler.execute();

    expect(positions()[1]).toBe('file-1');
  });
});
