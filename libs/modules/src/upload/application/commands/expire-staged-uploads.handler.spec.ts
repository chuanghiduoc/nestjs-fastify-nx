import { describe, expect, it, vi } from 'vitest';
import type { ObjectExpiryPort } from '@nestjs-fastify-nx/core';
import { readUploadRetention } from '../upload-retention';
import { ExpireStagedUploadsHandler } from './expire-staged-uploads';

const NOW = new Date('2026-10-23T12:00:00.000Z');
const TWO_DAYS_MS = 172_800_000;

describe('ExpireStagedUploadsHandler', () => {
  it('expires only staged objects that nobody confirmed inside the retention window', async () => {
    const deleteObjectsOlderThan = vi
      .fn<ObjectExpiryPort['deleteObjectsOlderThan']>()
      .mockResolvedValue(3);
    const handler = new ExpireStagedUploadsHandler(
      { deleteObjectsOlderThan },
      { ...readUploadRetention(), stagedRetainMs: TWO_DAYS_MS },
    );
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });

    try {
      await handler.execute();
    } finally {
      vi.useRealTimers();
    }

    expect(deleteObjectsOlderThan).toHaveBeenCalledExactlyOnceWith(
      'uploads',
      new Date('2026-10-21T12:00:00.000Z'),
    );
  });
});
