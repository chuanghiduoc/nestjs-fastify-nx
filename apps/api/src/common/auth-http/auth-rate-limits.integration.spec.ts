import { createHmac } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { RedisContainer, type StartedRedisContainer } from '@testcontainers/redis';
import { readSessionToken } from '@nestjs-fastify-nx/infra/auth';
import { composeServiceImage } from '@nestjs-fastify-nx/testing';
import { betterAuth } from 'better-auth';
import { fromNodeHeaders } from 'better-auth/node';
import fastifyCookie from '@fastify/cookie';
import Fastify, { type FastifyInstance } from 'fastify';
import Redis from 'ioredis';
import type { Logger } from 'nestjs-pino';
import {
  NETWORK_LIMITED_LOOSE_AUTH_PATHS,
  STRICT_RATE_LIMITED_AUTH_PATHS,
  registerAuthRateLimits,
} from './auth-rate-limits';
import { KnownDevices } from './known-devices';

const SIGN_IN = '/api/auth/sign-in/email';
const ACCOUNT_MAX = 2;
const NETWORK_MAX = 3;
const WINDOW_MS = 60_000;
const VICTIM = 'victim@example.com';
const NOISY_NETWORK = '203.0.113.7';
const OTHER_NETWORK = '198.51.100.9';
const ACCOUNT_BUCKETS = 'auth:account:*';
const GET_SESSION = '/api/auth/get-session';
const LIST_ORGANIZATIONS = '/api/auth/organization/list';
const SESSION_MAX = 2;
const CEILING = 6;
const PLAIN_COOKIE = 'better-auth.session_token';
const AUTH_SECRET = 'limiter-spec-secret-with-more-than-32-characters';

const signed = (token: string, secret = AUTH_SECRET) =>
  `${token}.${createHmac('sha256', secret).update(token).digest('base64')}`;

const base64Url = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');

const foreignJwt = (subject: string) => {
  const content = `${base64Url({ alg: 'HS256', typ: 'JWT' })}.${base64Url({ sub: subject })}`;
  return `${content}.${createHmac('sha256', 'gateway-secret').update(content).digest('base64url')}`;
};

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

  const buildApp = async (
    connection: Redis = redis,
    useSecureCookies = false,
  ): Promise<FastifyInstance> => {
    const fastify = Fastify({ logger: false, routerOptions: { ignoreTrailingSlash: true } });
    await fastify.register(fastifyCookie);
    const auth = betterAuth({
      secret: AUTH_SECRET,
      baseURL: 'http://localhost:3000',
      advanced: { useSecureCookies },
    });
    const configs = await registerAuthRateLimits(
      fastify,
      connection,
      {
        authRateLimitMax: ACCOUNT_MAX,
        authIpRateLimitMax: NETWORK_MAX,
        authRateLimitWindowMs: WINDOW_MS,
        authRateLimitFailOpen: false,
        authSessionRateLimitMax: SESSION_MAX,
        authSessionNetworkRateLimitMax: CEILING,
        authSessionRateLimitWindowMs: WINDOW_MS,
        readSessionToken: (req) => readSessionToken(auth, fromNodeHeaders(req.headers)),
        knownDevices: new KnownDevices('secret', false),
      },
      { warn: vi.fn(), error: vi.fn() } as unknown as Logger,
    );
    for (const path of STRICT_RATE_LIMITED_AUTH_PATHS) {
      fastify.all(path, configs.strictAuthRouteConfig, async () => ({
        reachedCredentialCheck: true,
      }));
    }
    for (const path of NETWORK_LIMITED_LOOSE_AUTH_PATHS) {
      fastify.all(path, configs.networkLimitedAuthRouteConfig, async () => ({ ok: true }));
    }
    fastify.all('/api/auth/*', configs.looseAuthRouteConfig, async () => ({ ok: true }));
    await fastify.ready();
    return fastify;
  };

  beforeEach(async () => {
    await redis.flushdb();
    app = await buildApp();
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

  describe('LOOSE routes', () => {
    const cookie = (token: string, name = PLAIN_COOKIE) => ({
      cookie: `${name}=${encodeURIComponent(signed(token))}`,
    });
    const bearer = (token: string) => ({ authorization: `Bearer ${signed(token)}` });

    const read = (
      headers: Record<string, string> = {},
      url = GET_SESSION,
      remoteAddress = NOISY_NETWORK,
    ) => app.inject({ method: 'GET', url, headers, remoteAddress });

    const statusesOf = async (count: number, send: (index: number) => ReturnType<typeof read>) => {
      const statuses: number[] = [];
      for (let index = 0; index < count; index += 1) statuses.push((await send(index)).statusCode);
      return statuses;
    };

    it('limits one session and leaves another session of the same address alone', async () => {
      expect(await statusesOf(SESSION_MAX + 1, () => read(cookie('one')))).toEqual([200, 200, 429]);

      expect((await read(cookie('two'))).statusCode).toBe(200);
    });

    it('describes the session limit, and answers a refusal with Problem Details', async () => {
      const first = await read(cookie('one'));
      expect(first.headers['x-ratelimit-limit']).toBe(String(SESSION_MAX));
      expect(first.headers['x-ratelimit-remaining']).toBe(String(SESSION_MAX - 1));
      await read(cookie('one'));

      const refused = await read(cookie('one'));

      expect(refused.statusCode).toBe(429);
      expect(refused.headers['x-ratelimit-limit']).toBe(String(SESSION_MAX));
      expect(refused.headers['x-ratelimit-remaining']).toBe('0');
      expect(Number(refused.headers['retry-after'])).toBeGreaterThan(0);
      expect(refused.json()).toMatchObject({ status: 429, code: 'rate_limited' });
    });

    it('follows a session to another address', async () => {
      await statusesOf(SESSION_MAX, () => read(cookie('one')));

      expect((await read(cookie('one'), GET_SESSION, OTHER_NETWORK)).statusCode).toBe(429);
    });

    it('counts a cookie and a bearer header that carry one session token together', async () => {
      await read(cookie('one'));
      await read(bearer('one'));

      expect((await read(cookie('one'))).statusCode).toBe(429);
      expect((await read(bearer('one'))).statusCode).toBe(429);
      expect((await read(bearer('two'))).statusCode).toBe(200);
    });

    it('recognizes the session cookie of an HTTPS deployment', async () => {
      const secureCookie = `__Secure-${PLAIN_COOKIE}`;
      await app.close();
      app = await buildApp(redis, true);

      const send = () => read(cookie('one', secureCookie));

      expect(await statusesOf(SESSION_MAX + 1, send)).toEqual([200, 200, 429]);
      expect((await read(cookie('two', secureCookie))).statusCode).toBe(200);
    });

    it('keeps users apart when a gateway adds one kind of foreign JWT to each request', async () => {
      const statuses = await statusesOf(4, (index) =>
        read(
          { ...cookie(`user-${index}`), authorization: `Bearer ${foreignJwt(`user-${index}`)}` },
          GET_SESSION,
          `198.51.100.${index}`,
        ),
      );

      expect(statuses).toEqual([200, 200, 200, 200]);
    });

    it('limits a session that adds a new invented bearer token to each request', async () => {
      const statuses = await statusesOf(SESSION_MAX + 1, (index) =>
        read({
          ...cookie('one'),
          authorization: `Bearer ${signed(`fake-${index}`, 'not-the-secret')}`,
        }),
      );

      expect(statuses).toEqual([200, 200, 429]);
    });

    it('limits a session that spells its bearer token in different ways', async () => {
      const [first = '', ...rest] = signed('one');
      const percentEncoded = `%${first.charCodeAt(0).toString(16)}${rest.join('')}`;
      const spellings = [signed('one'), encodeURIComponent(signed('one')), percentEncoded];

      const statuses = await statusesOf(spellings.length, (index) =>
        read({ authorization: `Bearer ${spellings[index]}` }),
      );

      expect(statuses).toEqual([200, 200, 429]);
    });

    it('counts the session of a valid bearer token, and not the cookie next to it', async () => {
      const statuses = await statusesOf(SESSION_MAX + 1, (index) =>
        read({ ...cookie(`cookie-${index}`), ...bearer('one') }),
      );

      expect(statuses).toEqual([200, 200, 429]);
    });

    it('counts invented tokens for their network', async () => {
      const statuses = await statusesOf(SESSION_MAX + 1, (index) =>
        read(
          { cookie: `${PLAIN_COOKIE}=${signed(`fake-${index}`, 'not-the-secret')}` },
          LIST_ORGANIZATIONS,
        ),
      );

      expect(statuses).toEqual([200, 200, 429]);
      expect(await redis.keys('*session:*')).toEqual([]);
    });

    it('stops many sessions at the ceiling of the network, and stores no key for the rest', async () => {
      const statuses = await statusesOf(CEILING + 3, (index) => read(cookie(`session-${index}`)));

      expect(statuses).toEqual([...Array(CEILING).fill(200), 429, 429, 429]);
      expect(await redis.keys('*session:*')).toHaveLength(CEILING);
      const refused = await read(cookie('one-more'));
      expect(refused.headers['x-ratelimit-limit']).toBe(String(CEILING));
      expect(refused.headers['x-ratelimit-remaining']).toBe('0');
      expect(Number(refused.headers['retry-after'])).toBeGreaterThan(0);
      expect(refused.headers['content-type']).toContain('application/problem+json');
      expect(refused.json()).toMatchObject({ status: 429, code: 'rate_limited' });
      expect((await read(cookie('one-more'), GET_SESSION, OTHER_NETWORK)).statusCode).toBe(200);
    });

    it('does not let one looping session spend the ceiling of its network', async () => {
      await statusesOf(CEILING * 2, () => read(cookie('looping')));

      expect((await read(cookie('other'))).statusCode).toBe(200);
    });

    it('applies only the ceiling to an anonymous session read', async () => {
      const first = await read();
      expect(first.headers['x-ratelimit-limit']).toBe(String(CEILING));
      expect(first.headers['x-ratelimit-remaining']).toBe(String(CEILING - 1));

      const statuses = await statusesOf(CEILING, () => read());

      expect(statuses).toEqual([...Array(CEILING - 1).fill(200), 429]);
    });

    it('counts other anonymous requests for each network', async () => {
      const send = () => read({}, LIST_ORGANIZATIONS);

      expect(await statusesOf(SESSION_MAX + 1, send)).toEqual([200, 200, 429]);
      expect((await read({}, LIST_ORGANIZATIONS, OTHER_NETWORK)).statusCode).toBe(200);
    });

    it.each([
      '/api/auth/organization/invite-member',
      '/api/auth/sign-in/social',
      '/api/auth/sign-in/%73ocial/',
      '/api/auth/callback/google',
      '/api/auth/reset-password/some-token',
      '/api/auth/verify-email?token=guess',
    ])('does not let a client with several sessions widen the network limit of %s', async (url) => {
      const statuses = await statusesOf(SESSION_MAX + 1, (index) =>
        read(cookie(`session-${index}`), url),
      );

      expect(statuses).toEqual([200, 200, 429]);
    });

    it('stores no session token in Redis', async () => {
      await read(cookie('raw-cookie-token'));
      await read(bearer('raw-bearer-token'));

      const keys = await redis.keys('*');

      expect(keys).toHaveLength(3);
      expect(keys.filter((key) => key.includes('raw-'))).toEqual([]);
    });

    it('serves the request when Redis does not answer', async () => {
      const stopped = new Redis({
        port: 1,
        lazyConnect: true,
        enableOfflineQueue: false,
        retryStrategy: () => null,
      });
      stopped.on('error', () => undefined);
      await expect(stopped.get('any')).rejects.toThrow();
      await app.close();
      app = await buildApp(stopped);

      expect(await statusesOf(CEILING + 1, () => read(cookie('one')))).toEqual(
        Array(CEILING + 1).fill(200),
      );
      stopped.disconnect();
    });
  });
});
