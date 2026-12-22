import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { RedisContainer, type StartedRedisContainer } from '@testcontainers/redis';
import { composeServiceImage } from '@nestjs-fastify-nx/testing';
import { generateId } from '@nestjs-fastify-nx/shared';
import Redis from 'ioredis';
import { QUEUE_COMMAND_OPTIONS } from './queue-connection';
import { LEASE_RENEW_INTERVAL_MS, RedisLeaderLease } from './redis-leader-lease';

const SHORTENED_TTL_MS = 15_000;
const ELECTION_DEADLINE_MS = LEASE_RENEW_INTERVAL_MS / 2;

describe('RedisLeaderLease on a fail-fast command client (integration)', () => {
  let container: StartedRedisContainer;
  let redis: Redis;
  let lease: RedisLeaderLease;
  const onError = vi.fn();

  beforeAll(async () => {
    container = await new RedisContainer(composeServiceImage('redis-cache')).start();
  }, 90_000);

  afterAll(async () => {
    await container?.stop();
  });

  beforeEach(() => {
    onError.mockClear();
    redis = new Redis(container.getConnectionUrl(), QUEUE_COMMAND_OPTIONS);
    redis.on('error', () => undefined);
    lease = new RedisLeaderLease({ redis, key: `lease-${generateId()}`, onError });
  });

  afterEach(async () => {
    await lease.stop();
    redis.disconnect();
  });

  const becomesLeader = () =>
    vi.waitFor(() => expect(lease.isLeader()).toBe(true), { timeout: ELECTION_DEADLINE_MS });

  it('wins the election as soon as a connection opened at startup is ready', async () => {
    expect(redis.status).not.toBe('ready');

    await lease.start();

    await becomesLeader();
    expect(onError).not.toHaveBeenCalled();
  });

  it('runs the first election before start resolves when the client is already connected', async () => {
    await vi.waitFor(() => expect(redis.status).toBe('ready'));

    await lease.start();

    expect(lease.isLeader()).toBe(true);
  });

  it('stops electing on reconnect after stop', async () => {
    await lease.start();
    await becomesLeader();
    await lease.stop();

    redis.disconnect(true);
    await vi.waitFor(() => expect(redis.status).not.toBe('ready'));
    await vi.waitFor(() => expect(redis.status).toBe('ready'), { timeout: ELECTION_DEADLINE_MS });

    expect(redis.listenerCount('ready')).toBe(0);
    expect(lease.isLeader()).toBe(false);
  });

  describe('with two contenders for one key', () => {
    let successorRedis: Redis;
    let successor: RedisLeaderLease;
    let key: string;
    let holderToken: string | null;

    beforeEach(async () => {
      key = `lease-${generateId()}`;
      successorRedis = new Redis(container.getConnectionUrl(), QUEUE_COMMAND_OPTIONS);
      successorRedis.on('error', () => undefined);
      lease = new RedisLeaderLease({ redis, key, onError });
      successor = new RedisLeaderLease({ redis: successorRedis, key, onError });
      await vi.waitFor(() =>
        expect([redis.status, successorRedis.status]).toEqual(['ready', 'ready']),
      );
      await lease.tick();
      holderToken = await redis.get(key);
      expect(holderToken).not.toBeNull();
    });

    afterEach(async () => {
      await successor.stop();
      successorRedis.disconnect();
    });

    it('refuses a contender while the holder is alive and leaves the lease time as it is', async () => {
      await redis.pexpire(key, SHORTENED_TTL_MS);

      await successor.tick();

      expect(successor.isLeader()).toBe(false);
      await expect(redis.get(key)).resolves.toBe(holderToken);
      await expect(redis.pttl(key)).resolves.toBeLessThanOrEqual(SHORTENED_TTL_MS);
    });

    it('does not let a stale holder release the lease of its successor', async () => {
      await redis.del(key);
      await successor.tick();
      const successorToken = await redis.get(key);
      await redis.pexpire(key, SHORTENED_TTL_MS);

      await lease.stop();
      expect(successor.isLeader()).toBe(true);
      await expect(redis.get(key)).resolves.toBe(successorToken);
      await expect(redis.pttl(key)).resolves.toBeLessThanOrEqual(SHORTENED_TTL_MS);
    });

    it('drops the leadership of a holder that renews after a successor took over', async () => {
      await redis.del(key);
      await successor.tick();
      const successorToken = await redis.get(key);

      await lease.tick();

      expect(lease.isLeader()).toBe(false);
      await expect(redis.get(key)).resolves.toBe(successorToken);
    });

    it('gives the lease back to its holder on the first tick after a failed renewal', async () => {
      vi.spyOn(redis, 'eval').mockRejectedValueOnce(new Error('connection reset'));
      await lease.tick();
      expect(lease.isLeader()).toBe(false);
      await redis.pexpire(key, SHORTENED_TTL_MS);

      await successor.tick();
      await lease.tick();

      expect(successor.isLeader()).toBe(false);
      expect(lease.isLeader()).toBe(true);
      await expect(redis.pttl(key)).resolves.toBeGreaterThan(SHORTENED_TTL_MS);
    });

    it('passes the lease to the contender after the holder stops', async () => {
      await lease.stop();

      await successor.tick();

      expect(successor.isLeader()).toBe(true);
    });
  });
});
