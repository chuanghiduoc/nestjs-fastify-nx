import { describe, expect, it, vi } from 'vitest';
import type Redis from 'ioredis';
import { RedisThrottlerStorage, THROTTLER_INCREMENT_SCRIPT } from './redis-throttler.storage';

function storageReplying(reply: unknown): { storage: RedisThrottlerStorage; redis: Redis } {
  const redis = { eval: vi.fn().mockResolvedValue(reply) } as unknown as Redis;
  return { storage: new RedisThrottlerStorage(redis), redis };
}

describe('RedisThrottlerStorage', () => {
  it('scopes the hit and block keys to the key and throttler name', async () => {
    const { storage, redis } = storageReplying([1, 60_000, 0, 0]);

    await storage.increment('client', 60_000, 10, 30_000, 'default');

    expect(redis.eval).toHaveBeenCalledWith(
      THROTTLER_INCREMENT_SCRIPT,
      2,
      '{client:default}:hits',
      '{client:default}:blocked',
      60_000,
      10,
      30_000,
    );
  });

  it('reports the window and block times in whole seconds', async () => {
    const { storage } = storageReplying(['11', '1500', '1', '29001']);

    await expect(storage.increment('client', 60_000, 10, 30_000, 'default')).resolves.toEqual({
      totalHits: 11,
      timeToExpire: 2,
      isBlocked: true,
      timeToBlockExpire: 30,
    });
  });

  it('never reports a negative remaining time', async () => {
    const { storage } = storageReplying([1, -1, 0, -2]);

    await expect(storage.increment('client', 60_000, 10, 0, 'default')).resolves.toMatchObject({
      timeToExpire: 0,
      timeToBlockExpire: 0,
    });
  });

  it('rounds fractional durations up to whole milliseconds', async () => {
    const { storage, redis } = storageReplying([1, 1001, 0, 0]);

    await storage.increment('client', 1000.4, 10, 0.2, 'default');

    expect(redis.eval).toHaveBeenCalledWith(
      THROTTLER_INCREMENT_SCRIPT,
      2,
      '{client:default}:hits',
      '{client:default}:blocked',
      1001,
      10,
      1,
    );
  });

  it.each([
    null,
    'OK',
    [1, 2, 3],
    [1, 'x', 0, 0],
    [null, null, null, null],
    ['', '', '', ''],
    ['1.5', 0, 0, 0],
  ])('rejects the malformed reply %j', async (reply) => {
    const { storage } = storageReplying(reply);

    await expect(storage.increment('client', 60_000, 10, 0, 'default')).rejects.toThrow(
      /Unexpected throttler storage reply/,
    );
  });
});
