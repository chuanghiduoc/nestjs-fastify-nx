import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ConfigService } from '@nestjs/config';
import type { EnvConfig } from '../../config/env.validation';
import { ThrottlerRedisStorage } from './throttler-redis.storage';

const redis = vi.hoisted(() => ({
  on: vi.fn(),
  eval: vi.fn(),
  quit: vi.fn().mockResolvedValue('OK'),
  disconnect: vi.fn(),
}));

vi.mock('../redis/api-redis.factory', () => ({
  REDIS_DB: { THROTTLER: 1 },
  createApiRedis: () => redis,
}));

function storageWith(failOpen: boolean): ThrottlerRedisStorage {
  const config = {
    get: (key: keyof EnvConfig) => (key === 'THROTTLER_FAIL_OPEN' ? failOpen : undefined),
  } as unknown as ConfigService<EnvConfig, true>;
  return new ThrottlerRedisStorage(config);
}

describe('ThrottlerRedisStorage', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it('issues a permit for the window when Redis fails and fail-open is on', async () => {
    redis.eval.mockRejectedValueOnce(new Error('connection lost'));

    await expect(
      storageWith(true).storage.increment('k', 60_000, 5, 60_000, 'default'),
    ).resolves.toEqual({
      totalHits: 0,
      timeToExpire: 60,
      isBlocked: false,
      timeToBlockExpire: 0,
    });
  });

  it('propagates the Redis failure when fail-open is off', async () => {
    redis.eval.mockRejectedValueOnce(new Error('connection lost'));

    await expect(
      storageWith(false).storage.increment('k', 60_000, 5, 60_000, 'default'),
    ).rejects.toThrow('connection lost');
  });

  it('closes its Redis connection on shutdown', async () => {
    await storageWith(true).onModuleDestroy();

    expect(redis.quit).toHaveBeenCalledOnce();
  });
});
