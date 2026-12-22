import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { RedisContainer, type StartedRedisContainer } from '@testcontainers/redis';
import { composeServiceImage } from '@nestjs-fastify-nx/testing';
import Redis from 'ioredis';
import { IdempotencyStore } from './idempotency-store';

const KEY = 'idem:key';
const FINGERPRINT = 'fingerprint';
const UPLOAD_LOCK_SECONDS = 930;
const LOCK_SECONDS = 60;
const RECORD_SECONDS = 3600;
const RESPONSE = {
  fingerprint: FINGERPRINT,
  status: 201,
  contentType: 'application/json',
  body: '{}',
};

describe('IdempotencyStore (integration)', () => {
  let container: StartedRedisContainer;
  let redis: Redis;
  let store: IdempotencyStore;

  beforeAll(async () => {
    container = await new RedisContainer(composeServiceImage('redis-cache')).start();
    redis = new Redis(container.getConnectionUrl());
    store = new IdempotencyStore(redis, UPLOAD_LOCK_SECONDS, RECORD_SECONDS);
  }, 90_000);

  afterAll(async () => {
    await redis?.quit();
    await container?.stop();
  });

  beforeEach(async () => {
    await redis.flushdb();
  });

  async function acquire(): Promise<string> {
    const result = await store.acquire(KEY, FINGERPRINT);
    if (!result.acquired) throw new Error('expected the lock');
    return result.ownerToken;
  }

  async function replacedOwner(): Promise<{ previous: string; current: string }> {
    const previous = await acquire();
    await redis.del(KEY);
    return { previous, current: await acquire() };
  }

  it.each<[string, (ownerToken: string) => Promise<boolean>]>([
    ['complete', (ownerToken) => store.complete(KEY, ownerToken, RESPONSE)],
    ['release', (ownerToken) => store.release(KEY, ownerToken)],
    ['capLockTtl', (ownerToken) => store.capLockTtl(KEY, ownerToken, LOCK_SECONDS)],
  ])('%s changes the lock only for its present owner', async (_operation, run) => {
    const { previous, current } = await replacedOwner();
    const lock = await redis.get(KEY);

    expect(await run(previous)).toBe(false);
    expect(await redis.get(KEY)).toBe(lock);
    expect(await redis.pttl(KEY)).toBeGreaterThan(LOCK_SECONDS * 1000);
    expect(await run(current)).toBe(true);
  });

  it('completes the lock into a record that a repeated request reads', async () => {
    await store.complete(KEY, await acquire(), RESPONSE);

    expect(await store.acquire(KEY, FINGERPRINT)).toEqual({
      acquired: false,
      record: { ...RESPONSE, state: 'completed' },
    });
    expect(await redis.pttl(KEY)).toBeGreaterThan(UPLOAD_LOCK_SECONDS * 1000);
  });

  it('shortens the time of a lock and never extends it', async () => {
    const ownerToken = await acquire();

    await store.capLockTtl(KEY, ownerToken, LOCK_SECONDS);
    const extended = await store.capLockTtl(KEY, ownerToken, UPLOAD_LOCK_SECONDS);

    expect(extended).toBe(false);
    expect(await redis.pttl(KEY)).toBeLessThanOrEqual(LOCK_SECONDS * 1000);
  });
});
