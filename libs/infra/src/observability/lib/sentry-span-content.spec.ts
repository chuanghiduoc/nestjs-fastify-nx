import { createRequire } from 'node:module';
import { createServer, type AddressInfo, type Server } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import * as Sentry from '@sentry/nestjs';
import type * as FastifyModule from 'fastify';
import type * as IoredisModule from 'ioredis';
import { startRecordingServer, type RecordingServer } from '@nestjs-fastify-nx/testing';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { startSentry } from './start-sentry';

const requireAsBundleDoes = createRequire(import.meta.url);
const SEARCHED_PERSON = 'Nguyen-Van-An';
const RECIPIENT_NAME = 'Tran-Thi-Binh';
const LINK_SIGNATURE = 'fixture-signature-of-a-download-link';
const DOWNLOAD_ROUTE = '/api/v1/storage/local/objects';

function startReplyingRedis(): Promise<Server> {
  const server = createServer((socket) => {
    socket.on('data', (chunk) => {
      const commands = chunk.toString().match(/^\*\d+\r\n/gm) ?? [];
      socket.write('+OK\r\n'.repeat(commands.length));
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

describe('request and queue data in the spans that Sentry receives', () => {
  let sentry: RecordingServer;
  let redisServer: Server;
  let redis: IoredisModule.Redis;
  let api: FastifyModule.FastifyInstance;
  let spans: string;

  beforeAll(async () => {
    [sentry, redisServer] = await Promise.all([startRecordingServer(), startReplyingRedis()]);
    vi.stubEnv('SENTRY_DSN', `http://public@${sentry.host}/1`);
    vi.stubEnv('SENTRY_TRACES_SAMPLE_RATE', '1');
    vi.stubEnv('NODE_ENV', 'test');
    startSentry({ serviceName: 'api' });
    const { fastify } = requireAsBundleDoes('fastify') as typeof FastifyModule;
    const ioredis = requireAsBundleDoes('ioredis') as typeof IoredisModule;
    redis = new ioredis.Redis({
      host: '127.0.0.1',
      port: (redisServer.address() as AddressInfo).port,
      enableReadyCheck: false,
    });
    api = fastify();
    api.get('/api/v1/users', async () => {
      await redis.eval('return 1', 1, 'bull:email', JSON.stringify({ name: RECIPIENT_NAME }));
      return 'ok';
    });
    api.get(DOWNLOAD_ROUTE, async () => 'the file');
    const url = await api.listen({ port: 0, host: '127.0.0.1' });
    for (const path of [
      `/api/v1/users?search=${SEARCHED_PERSON}`,
      `${DOWNLOAD_ROUTE}?bucket=files&key=a.pdf&expires=1&signature=${LINK_SIGNATURE}`,
    ]) {
      await (await fetch(url + path)).text();
    }
    await sleep(100);
    await Sentry.flush(5_000);
    spans = sentry.bodies.filter((body) => body.includes('{"type":"span"')).join('\n');
  });

  afterAll(async () => {
    redis.disconnect();
    await api.close();
    redisServer.close();
    await Sentry.close(2_000);
    vi.unstubAllEnvs();
    await sentry.close();
  });

  it.each([
    ['search term', '/api/v1/users', SEARCHED_PERSON],
    ['signature of a download link', DOWNLOAD_ROUTE, LINK_SIGNATURE],
    ['argument of a Redis command', '"db.operation.name":{"value":"eval"', RECIPIENT_NAME],
  ])('hold no %s', (_label, recorded, secret) => {
    expect(spans).toContain(recorded);
    expect(spans).not.toContain(secret);
  });
});
