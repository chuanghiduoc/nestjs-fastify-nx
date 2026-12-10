import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { RedisContainer, type StartedRedisContainer } from '@testcontainers/redis';
import Redis from 'ioredis';
import { composeServiceImage } from '@nestjs-fastify-nx/testing';
import { RedisThrottlerStorage } from './redis-throttler.storage';

const LIMIT = 2;
const WINDOW_MS = 60_000;
const BLOCK_MS = 400;
const THROTTLER = 'default';

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe('RedisThrottlerStorage (integration)', () => {
  let container: StartedRedisContainer;
  let redis: Redis;
  let storage: RedisThrottlerStorage;

  beforeAll(async () => {
    container = await new RedisContainer(composeServiceImage('redis-cache')).start();
    redis = new Redis(container.getConnectionUrl());
    storage = new RedisThrottlerStorage(redis);
  }, 90_000);

  afterAll(async () => {
    await redis?.quit();
    await container?.stop();
  });

  beforeEach(async () => {
    await redis.flushdb();
  });

  const hit = (key: string, blockMs = BLOCK_MS, windowMs = WINDOW_MS) =>
    storage.increment(key, windowMs, LIMIT, blockMs, THROTTLER);

  it('counts hits up to the limit without blocking', async () => {
    await hit('a');
    const second = await hit('a');

    expect(second).toMatchObject({ totalHits: 2, isBlocked: false, timeToBlockExpire: 0 });
    expect(second.timeToExpire).toBe(WINDOW_MS / 1000);
  });

  it('blocks the hit past the limit for the block duration', async () => {
    await hit('a');
    await hit('a');
    const third = await hit('a');

    expect(third).toMatchObject({ totalHits: 3, isBlocked: true, timeToBlockExpire: 1 });
  });

  it('does not count hits made while blocked', async () => {
    for (let attempt = 0; attempt < 3; attempt += 1) await hit('a');
    for (let attempt = 0; attempt < 5; attempt += 1) await hit('a');

    expect(await redis.get('{a:default}:hits')).toBe(String(LIMIT + 1));
  });

  it('answers a hit during the block with the limit exceeded and the block time left', async () => {
    for (let attempt = 0; attempt < 3; attempt += 1) await hit('a');

    await expect(hit('a')).resolves.toMatchObject({
      totalHits: LIMIT + 1,
      isBlocked: true,
      timeToBlockExpire: 1,
    });
  });

  it('starts a fresh window once a block as long as the window expires', async () => {
    for (let attempt = 0; attempt < 3; attempt += 1) await hit('a', BLOCK_MS, BLOCK_MS);
    await sleep(BLOCK_MS + 100);

    await expect(hit('a', BLOCK_MS, BLOCK_MS)).resolves.toMatchObject({
      totalHits: 1,
      isBlocked: false,
    });
  });

  it('keeps the window count when the block is shorter than the window', async () => {
    for (let attempt = 0; attempt < 3; attempt += 1) await hit('a');
    await sleep(BLOCK_MS + 100);

    await expect(hit('a')).resolves.toMatchObject({ isBlocked: true });
  });

  it('lets exactly the limit through under concurrent hits', async () => {
    const results = await Promise.all(Array.from({ length: 20 }, () => hit('a')));

    expect(results.filter((result) => !result.isBlocked)).toHaveLength(LIMIT);
  });

  it('restores the window expiry on a counter that lost it', async () => {
    await redis.set('{a:default}:hits', 1);

    await hit('a');

    expect(await redis.pttl('{a:default}:hits')).toBeGreaterThan(0);
  });

  it('recovers after the window when the block duration is zero', async () => {
    for (let attempt = 0; attempt < 3; attempt += 1) await hit('a', 0, BLOCK_MS);
    await sleep(BLOCK_MS + 100);

    await expect(hit('a', 0, BLOCK_MS)).resolves.toMatchObject({ totalHits: 1, isBlocked: false });
  });

  it('does not extend the window on later hits', async () => {
    await hit('a', BLOCK_MS, 1_000);
    const firstTtl = await redis.pttl('{a:default}:hits');
    await sleep(200);
    await hit('a', BLOCK_MS, 1_000);

    expect(await redis.pttl('{a:default}:hits')).toBeLessThan(firstTtl);
  });

  it('reports a block without a block key when the block duration is zero', async () => {
    for (let attempt = 0; attempt < 2; attempt += 1) await hit('a', 0);
    const third = await hit('a', 0);

    expect(third).toMatchObject({ totalHits: 3, isBlocked: true });
    expect(await redis.exists('{a:default}:blocked')).toBe(0);
  });

  it('keeps separate budgets per key and per throttler name', async () => {
    for (let attempt = 0; attempt < 3; attempt += 1) await hit('a');

    await expect(hit('b')).resolves.toMatchObject({ totalHits: 1, isBlocked: false });
    await expect(
      storage.increment('a', WINDOW_MS, LIMIT, BLOCK_MS, 'burst'),
    ).resolves.toMatchObject({ totalHits: 1, isBlocked: false });
  });
});
