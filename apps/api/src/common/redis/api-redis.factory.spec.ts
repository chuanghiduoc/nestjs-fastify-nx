import { once } from 'node:events';
import { createServer, type AddressInfo, type Socket } from 'node:net';
import { describe, expect, it, vi } from 'vitest';
import fastifyCookie from '@fastify/cookie';
import Fastify, { type FastifyInstance } from 'fastify';
import type Redis from 'ioredis';
import type { Logger } from 'nestjs-pino';
import { KnownDevices } from '../auth-http/known-devices';
import { registerAuthRateLimits } from '../auth-http/auth-rate-limits';
import {
  API_REDIS_REPLY_TIMEOUT_MS,
  REDIS_DB,
  createApiRedis,
  createManagedApiRedis,
} from './api-redis.factory';

function makeFastifyMock() {
  const hooks: Record<string, (() => Promise<void>)[]> = {};
  return {
    addHook: vi.fn((name: string, fn: () => Promise<void>) => {
      (hooks[name] ??= []).push(fn);
    }),
    hooks,
  } as unknown as FastifyInstance & { hooks: Record<string, (() => Promise<void>)[]> };
}

function makeLoggerMock() {
  return { warn: vi.fn() } as unknown as Logger;
}

describe('createManagedApiRedis', () => {
  it('logs errors under the given label', () => {
    const fastify = makeFastifyMock();
    const logger = makeLoggerMock();

    const client = createManagedApiRedis(fastify, logger, {
      config: { host: 'localhost', port: 6379 },
      db: 0,
      label: 'Idempotency',
    });

    const err = new Error('boom');
    client.emit('error', err);

    expect(logger.warn).toHaveBeenCalledWith({ err }, 'Idempotency Redis error');
    void client.disconnect();
  });

  it('registers an onClose hook that closes the client', async () => {
    const fastify = makeFastifyMock();
    const logger = makeLoggerMock();

    const client = createManagedApiRedis(fastify, logger, {
      config: { host: 'localhost', port: 6379 },
      db: 0,
      label: 'Rate-limit',
    });
    const disconnectSpy = vi.spyOn(client, 'disconnect').mockResolvedValue(undefined);
    vi.spyOn(client, 'quit').mockRejectedValue(new Error('already closed'));

    expect(fastify.addHook).toHaveBeenCalledWith('onClose', expect.any(Function));
    await fastify.hooks['onClose']?.[0]?.();

    expect(disconnectSpy).toHaveBeenCalledOnce();
  });
});

const BULK_ARRAY_HEADER = /^\*(\d+)\r\n/;
const BULK_STRING_HEADER = /^\$(\d+)\r\n/;
const LINE_BREAK_LENGTH = 2;
const MARKER = 'reply-timeout-marker';
const SIGN_IN = '/api/auth/sign-in/email';
const STILL_WAITING = 'still waiting';

interface FakeRedisServer {
  readonly port: number;
  readonly commands: string[];
  stopAnswering(): void;
  answerAgain(): void;
  close(): Promise<void>;
}

function takeCommand(buffer: string): { command: string; rest: string } | undefined {
  const header = BULK_ARRAY_HEADER.exec(buffer);
  if (!header) return undefined;
  const parts: string[] = [];
  let offset = header[0].length;
  for (let index = 0; index < Number(header[1]); index += 1) {
    const length = BULK_STRING_HEADER.exec(buffer.slice(offset));
    if (!length) return undefined;
    const start = offset + length[0].length;
    const end = start + Number(length[1]);
    if (buffer.length < end + LINE_BREAK_LENGTH) return undefined;
    parts.push(buffer.slice(start, end));
    offset = end + LINE_BREAK_LENGTH;
  }
  return { command: parts.join(' '), rest: buffer.slice(offset) };
}

async function startFakeRedis(): Promise<FakeRedisServer> {
  const commands: string[] = [];
  const sockets = new Set<Socket>();
  let answering = true;
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => undefined);
    let buffer = '';
    socket.on('data', (chunk) => {
      buffer += chunk.toString('latin1');
      for (let next = takeCommand(buffer); next; next = takeCommand(buffer)) {
        buffer = next.rest;
        commands.push(next.command);
        if (answering) socket.write('+OK\r\n');
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    port: (server.address() as AddressInfo).port,
    commands,
    stopAnswering: () => {
      answering = false;
    },
    answerAgain: () => {
      answering = true;
    },
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

async function withSilentRedis(
  run: (redis: Redis, server: FakeRedisServer) => Promise<void>,
): Promise<void> {
  const server = await startFakeRedis();
  const redis = createApiRedis({ host: '127.0.0.1', port: server.port }, REDIS_DB.RATE_LIMIT);
  redis.on('error', () => undefined);
  try {
    await once(redis, 'ready');
    server.stopAnswering();
    await run(redis, server);
  } finally {
    redis.disconnect();
    await server.close();
  }
}

function settledWithin<T>(work: Promise<T>, ms: number): Promise<T | typeof STILL_WAITING> {
  return Promise.race([
    work,
    new Promise<typeof STILL_WAITING>((resolve) => setTimeout(() => resolve(STILL_WAITING), ms)),
  ]);
}

describe('createApiRedis against a server that stops answering', () => {
  it.concurrent('rejects a command the server never answers', async () => {
    await withSilentRedis(async (redis) => {
      const outcome = await settledWithin(
        redis.set(MARKER, '1').then(
          () => 'answered',
          (error: Error) => error.message,
        ),
        API_REDIS_REPLY_TIMEOUT_MS * 3,
      );

      expect(outcome).toBe('Command timed out');
    });
  });

  it.concurrent(
    'refuses later commands at once while the silent connection is replaced',
    async () => {
      await withSilentRedis(async (redis) => {
        await redis.set(MARKER, '1').catch(() => undefined);
        await vi.waitFor(() => expect(redis.status).not.toBe('ready'));

        const startedAt = Date.now();
        await expect(redis.get(MARKER)).rejects.toThrow(/enableOfflineQueue/);

        expect(Date.now() - startedAt).toBeLessThan(API_REDIS_REPLY_TIMEOUT_MS / 2);
      });
    },
  );

  it.concurrent('does not replay a timed-out command once the server answers again', async () => {
    await withSilentRedis(async (redis, server) => {
      await redis.set(MARKER, '1').catch(() => undefined);
      await vi.waitFor(() => expect(redis.status).not.toBe('ready'));

      server.answerAgain();
      await once(redis, 'ready');
      await redis.get('after-recovery');

      expect(server.commands.filter((command) => command.includes(MARKER))).toHaveLength(1);
    });
  });

  it.concurrent.each([
    { failOpen: false, expectedStatus: 503 },
    { failOpen: true, expectedStatus: 200 },
  ])(
    'lets the auth limiters apply their failure policy (fail open: $failOpen)',
    async ({ failOpen, expectedStatus }) => {
      await withSilentRedis(async (redis) => {
        const app = Fastify({ logger: false });
        await app.register(fastifyCookie);
        const { strictAuthRouteConfig } = await registerAuthRateLimits(
          app,
          redis,
          {
            authRateLimitMax: 5,
            authIpRateLimitMax: 50,
            authRateLimitWindowMs: 60_000,
            authRateLimitFailOpen: failOpen,
            authSessionRateLimitMax: 60,
            authSessionNetworkRateLimitMax: 600,
            authSessionRateLimitWindowMs: 60_000,
            readSessionToken: async () => undefined,
            knownDevices: new KnownDevices('secret', false),
          },
          { warn: vi.fn(), error: vi.fn() } as unknown as Logger,
        );
        app.post(SIGN_IN, strictAuthRouteConfig, async () => ({ reachedCredentialCheck: true }));
        await app.ready();

        const outcome = await settledWithin(
          app.inject({
            method: 'POST',
            url: SIGN_IN,
            payload: { email: 'someone@example.com', password: 'irrelevant' },
          }),
          API_REDIS_REPLY_TIMEOUT_MS * 3,
        );
        await app.close();

        expect(outcome).not.toBe(STILL_WAITING);
        expect(outcome).toMatchObject({ statusCode: expectedStatus });
      });
    },
  );
});
