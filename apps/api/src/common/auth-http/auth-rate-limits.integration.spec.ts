import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { RedisContainer, type StartedRedisContainer } from '@testcontainers/redis';
import { composeServiceImage } from '@nestjs-fastify-nx/testing';
import fastifyCookie from '@fastify/cookie';
import Fastify, { type FastifyInstance } from 'fastify';
import Redis from 'ioredis';
import type { Logger } from 'nestjs-pino';
import { registerAuthRateLimits } from './auth-rate-limits';
import { KnownDevices } from './known-devices';

const SIGN_IN = '/api/auth/sign-in/email';
const ACCOUNT_MAX = 2;
const NETWORK_MAX = 3;
const WINDOW_MS = 60_000;
const VICTIM = 'victim@example.com';
const NOISY_NETWORK = '203.0.113.7';
const OTHER_NETWORK = '198.51.100.9';
const ACCOUNT_BUCKETS = 'auth:account:*';

describe('registerAuthRateLimits (integration)', () => {
  let container: StartedRedisContainer;
  let redis: Redis;
  let app: FastifyInstance;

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
    app = Fastify({ logger: false });
    await app.register(fastifyCookie);
    const { strictAuthRouteConfig } = await registerAuthRateLimits(
      app,
      redis,
      {
        authRateLimitMax: ACCOUNT_MAX,
        authIpRateLimitMax: NETWORK_MAX,
        authRateLimitWindowMs: WINDOW_MS,
        authRateLimitFailOpen: false,
        authSessionRateLimitMax: 100,
        authSessionRateLimitWindowMs: WINDOW_MS,
        knownDevices: new KnownDevices('secret', false),
      },
      { warn: vi.fn(), error: vi.fn() } as unknown as Logger,
    );
    app.post(SIGN_IN, strictAuthRouteConfig, async () => ({ reachedCredentialCheck: true }));
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
  });

  const signIn = (remoteAddress: string, payload: Record<string, unknown>) =>
    app.inject({ method: 'POST', url: SIGN_IN, remoteAddress, payload });

  const spendNetworkBudget = async (remoteAddress: string): Promise<void> => {
    for (let attempt = 0; attempt < NETWORK_MAX; attempt += 1) {
      await signIn(remoteAddress, { password: 'irrelevant' });
    }
  };

  it('refuses a network that is over its budget without charging the account it names', async () => {
    await spendNetworkBudget(NOISY_NETWORK);

    const statuses: number[] = [];
    for (let attempt = 0; attempt < ACCOUNT_MAX + 3; attempt += 1) {
      const res = await signIn(NOISY_NETWORK, { email: VICTIM, password: 'guess' });
      statuses.push(res.statusCode);
    }

    expect(statuses).toEqual(Array(ACCOUNT_MAX + 3).fill(429));
    expect(await redis.keys(ACCOUNT_BUCKETS)).toEqual([]);
  });

  it('still lets that account reach the credential check from another network', async () => {
    await spendNetworkBudget(NOISY_NETWORK);
    for (let attempt = 0; attempt < ACCOUNT_MAX + 3; attempt += 1) {
      await signIn(NOISY_NETWORK, { email: VICTIM, password: 'guess' });
    }

    const res = await signIn(OTHER_NETWORK, { email: VICTIM, password: 'correct' });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ reachedCredentialCheck: true });
  });

  it('counts a request against its network even when the account hook refuses it', async () => {
    const malformed = await signIn(NOISY_NETWORK, { email: ['not', 'a', 'string'] });

    expect(malformed.statusCode).toBe(400);
    expect(malformed.headers['x-ratelimit-limit']).toBe(String(NETWORK_MAX));
    expect(malformed.headers['x-ratelimit-remaining']).toBe(String(NETWORK_MAX - 1));
  });

  it('describes the account bucket, not the network bucket, on an account refusal', async () => {
    for (let attempt = 0; attempt < ACCOUNT_MAX; attempt += 1) {
      await signIn(OTHER_NETWORK, { email: VICTIM, password: 'guess' });
    }

    const res = await signIn(OTHER_NETWORK, { email: VICTIM, password: 'guess' });

    expect(res.statusCode).toBe(429);
    expect(res.headers['x-ratelimit-limit']).toBe(String(ACCOUNT_MAX));
    expect(res.headers['x-ratelimit-remaining']).toBe('0');
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
    expect(res.headers['x-ratelimit-reset']).toBe(res.headers['retry-after']);
  });
});
