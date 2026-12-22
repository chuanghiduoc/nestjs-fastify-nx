import { describe, expect, it, vi } from 'vitest';
import type { ConfigService } from '@nestjs/config';
import { LocalStorageAdapter, type StoragePort } from '@nestjs-fastify-nx/infra/storage';
import { LocalStagingExpiryTask } from './local-staging-expiry.task';
import type { LeaderJobRunner } from '../leadership/leader-job.runner';
import type { SchedulerEnvConfig } from '../../config/env.validation';

const EXPIRY_DAYS = 2;
const NOW = new Date('2026-10-23T12:00:00.000Z');

function buildTask(storage: StoragePort) {
  const config = {
    get: vi.fn().mockReturnValue(EXPIRY_DAYS),
  } as unknown as ConfigService<SchedulerEnvConfig, true>;
  const jobs = { run: (_label: string, job: () => Promise<unknown>) => job() };
  return new LocalStagingExpiryTask(storage, config, jobs as unknown as LeaderJobRunner);
}

function localStorage(deleteObjectsOlderThan: ReturnType<typeof vi.fn>): LocalStorageAdapter {
  const storage = Object.create(LocalStorageAdapter.prototype) as LocalStorageAdapter;
  Object.assign(storage, { deleteObjectsOlderThan });
  return storage;
}

describe('LocalStagingExpiryTask', () => {
  it('expires staging objects older than the configured window on the leader', async () => {
    const sweep = vi.fn().mockResolvedValue(3);
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });

    try {
      await buildTask(localStorage(sweep)).expire();
    } finally {
      vi.useRealTimers();
    }

    expect(sweep).toHaveBeenCalledWith(
      'uploads',
      new Date(NOW.getTime() - EXPIRY_DAYS * 86_400_000),
    );
  });

  it('does nothing when storage is not the local driver', async () => {
    await expect(buildTask({} as StoragePort).expire()).resolves.toBeUndefined();
  });
});
