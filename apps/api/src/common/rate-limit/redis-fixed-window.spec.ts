import { describe, expect, it, vi } from 'vitest';
import type { Redis } from 'ioredis';
import {
  FIXED_WINDOW_ADMIT_SCRIPT,
  FIXED_WINDOW_INCR_SCRIPT,
  FIXED_WINDOW_REFUND_SCRIPT,
  redisFixedWindowAdmit,
  redisFixedWindowIncr,
  redisFixedWindowRefund,
} from './redis-fixed-window';

function makeRedis(evalResult: unknown): Redis {
  return { eval: vi.fn().mockResolvedValue(evalResult) } as unknown as Redis;
}

describe('redisFixedWindowIncr', () => {
  it('passes the fixed-window script, key and window (ms) to EVAL', async () => {
    const redis = makeRedis([1, 60_000]);
    await redisFixedWindowIncr(redis, 'k', 60_000);
    expect(redis.eval).toHaveBeenCalledWith(FIXED_WINDOW_INCR_SCRIPT, 1, 'k', '60000');
  });

  it('coerces string replies (RESP2 returns integers as strings) to numbers', async () => {
    const redis = makeRedis(['3', '45000']);
    await expect(redisFixedWindowIncr(redis, 'k', 60_000)).resolves.toEqual({
      count: 3,
      ttlMs: 45_000,
    });
  });

  it('clamps a negative TTL (key with no expiry: PTTL === -1) to 0', async () => {
    const redis = makeRedis([2, -1]);
    await expect(redisFixedWindowIncr(redis, 'k', 60_000)).resolves.toEqual({ count: 2, ttlMs: 0 });
  });

  it('throws on a malformed count reply instead of granting an unbounded budget', async () => {
    const redis = makeRedis(['nope', 1000]);
    await expect(redisFixedWindowIncr(redis, 'k', 60_000)).rejects.toThrow(
      /Unexpected fixed-window counter reply/,
    );
  });
});

describe('redisFixedWindowRefund', () => {
  it('passes the refund script, key and the remaining window of the charge to EVAL', async () => {
    const redis = makeRedis(0);
    await redisFixedWindowRefund(redis, 'k', { count: 2, ttlMs: 45_000 });
    expect(redis.eval).toHaveBeenCalledWith(FIXED_WINDOW_REFUND_SCRIPT, 1, 'k', '45000');
  });
});

describe('redisFixedWindowAdmit', () => {
  const budget = { windowMs: 60_000, max: 10 };

  it('passes the script, key, window, budget and charge flag to EVAL', async () => {
    const redis = makeRedis([0, 60_000]);

    await redisFixedWindowAdmit(redis, 'k', budget, true);
    await redisFixedWindowAdmit(redis, 'k', budget, false);

    expect(redis.eval).toHaveBeenNthCalledWith(
      1,
      FIXED_WINDOW_ADMIT_SCRIPT,
      1,
      'k',
      '60000',
      '10',
      '1',
    );
    expect(redis.eval).toHaveBeenNthCalledWith(
      2,
      FIXED_WINDOW_ADMIT_SCRIPT,
      1,
      'k',
      '60000',
      '10',
      '0',
    );
  });

  it('reports an admitted attempt, clamping the TTL of a key that does not exist', async () => {
    const redis = makeRedis([0, -2]);

    await expect(redisFixedWindowAdmit(redis, 'k', budget, false)).resolves.toEqual({
      blocked: false,
      ttlMs: 0,
    });
  });

  it('reports a spent budget with the time left, coercing string replies', async () => {
    const redis = makeRedis(['1', '45000']);

    await expect(redisFixedWindowAdmit(redis, 'k', budget, true)).resolves.toEqual({
      blocked: true,
      ttlMs: 45_000,
    });
  });

  it('throws on a malformed reply instead of admitting the attempt', async () => {
    const redis = makeRedis(['nope', 1000]);

    await expect(redisFixedWindowAdmit(redis, 'k', budget, true)).rejects.toThrow(
      /Unexpected fixed-window admission reply/,
    );
  });
});
