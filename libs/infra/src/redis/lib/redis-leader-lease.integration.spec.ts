import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { RedisContainer, type StartedRedisContainer } from '@testcontainers/redis';
import { composeServiceImage } from '@nestjs-fastify-nx/testing';
import { generateId } from '@nestjs-fastify-nx/shared';
import Redis from 'ioredis';
import { QUEUE_COMMAND_OPTIONS } from './queue-connection';
import { LEASE_RENEW_INTERVAL_MS, RedisLeaderLease } from './redis-leader-lease';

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
});
