import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { RedisContainer, type StartedRedisContainer } from '@testcontainers/redis';
import { composeServiceImage } from '@nestjs-fastify-nx/testing';
import Redis from 'ioredis';
import { redisFixedWindowCharge, redisFixedWindowPeek } from './redis-fixed-window';

const KEY = 'budget:203.0.113.7';
const MAX = 3;
const WINDOW_MS = 60_000;
const REMAINING_MS = 30_000;
const SHORT_WINDOW_MS = 300;
const BUDGET = { windowMs: WINDOW_MS, max: MAX };

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe('fixed-window admission (integration)', () => {
  let container: StartedRedisContainer;
  let redis: Redis;

  beforeAll(async () => {
    container = await new RedisContainer(composeServiceImage('redis-cache')).start();
    redis = new Redis(container.getConnectionUrl());
  }, 90_000);

  afterAll(async () => {
    await redis?.quit();
    await container?.stop();
  });

  beforeEach(async () => {
    await redis.flushdb();
  });

  const charged = (budget = BUDGET) => redisFixedWindowCharge(redis, KEY, budget);
  const uncharged = (budget = BUDGET) => redisFixedWindowPeek(redis, KEY, budget);

  it('admits and counts charged attempts up to the budget', async () => {
    for (let attempt = 0; attempt < MAX; attempt += 1) {
      expect((await charged()).blocked).toBe(false);
    }

    expect(await redis.get(KEY)).toBe(String(MAX));
  });

  it('blocks every attempt once the budget is spent, charged or not', async () => {
    for (let attempt = 0; attempt < MAX; attempt += 1) await charged();

    const afterBudget = [await charged(), await uncharged()];

    expect(afterBudget.map((admission) => admission.blocked)).toEqual([true, true]);
    expect(afterBudget.every((admission) => admission.ttlMs > 0)).toBe(true);
  });

  it('does not count attempts made while blocked', async () => {
    for (let attempt = 0; attempt < MAX + 5; attempt += 1) await charged();

    expect(await redis.get(KEY)).toBe(String(MAX));
  });

  it('admits an uncharged attempt without creating the counter', async () => {
    const admission = await uncharged();

    expect(admission).toEqual({ blocked: false, ttlMs: 0 });
    expect(await redis.exists(KEY)).toBe(0);
  });

  it('starts the window on the first charge and never extends it', async () => {
    const first = await charged();
    await redis.pexpire(KEY, REMAINING_MS);

    const second = await charged();

    expect(first.ttlMs).toBeGreaterThan(REMAINING_MS);
    expect(second.ttlMs).toBeGreaterThan(0);
    expect(second.ttlMs).toBeLessThanOrEqual(REMAINING_MS);
  });

  it('admits again once the window has passed', async () => {
    const budget = { windowMs: SHORT_WINDOW_MS, max: MAX };
    for (let attempt = 0; attempt < MAX; attempt += 1) await charged(budget);
    await sleep(SHORT_WINDOW_MS + 100);

    expect((await uncharged(budget)).blocked).toBe(false);
  });

  it('admits exactly the budget out of a concurrent burst', async () => {
    const burst = await Promise.all(Array.from({ length: MAX * 5 }, () => charged()));

    expect(burst.filter((admission) => !admission.blocked)).toHaveLength(MAX);
    expect(await redis.get(KEY)).toBe(String(MAX));
  });
});
