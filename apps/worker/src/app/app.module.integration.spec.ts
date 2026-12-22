import { createServer, type AddressInfo, type Server } from 'node:net';
import { Readable } from 'node:stream';
import { getQueueToken } from '@nestjs/bullmq';
import { Test, type TestingModule } from '@nestjs/testing';
import { RedisContainer, type StartedRedisContainer } from '@testcontainers/redis';
import type { Queue } from 'bullmq';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { STORAGE_PORT } from '@nestjs-fastify-nx/core';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import { LivenessProbeService } from '@nestjs-fastify-nx/infra/observability';
import type { UploadVerificationRequest } from '@nestjs-fastify-nx/modules/upload';
import { BULL_JOB_NAMES, generateId, QUEUE_NAMES } from '@nestjs-fastify-nx/shared';
import {
  composeServiceImage,
  createMigratedTestDatabase,
  workerRoleUrl,
  type TestDatabase,
} from '@nestjs-fastify-nx/testing';

const LOOPBACK = '127.0.0.1';
const BUCKET = 'uploads';
const VERIFICATION_TIMEOUT_MS = 20_000;
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(64),
]);
const NOT_A_PNG = Buffer.from('<html>not an image</html>');

async function startCleanScanner(): Promise<Server> {
  const server = createServer((socket) => {
    socket.on('error', () => undefined);
    socket.on('end', () => socket.end('stream: OK\0'));
    socket.resume();
  });
  await new Promise<void>((resolve) => server.listen(0, LOOPBACK, resolve));
  return server;
}

describe('worker AppModule (integration)', () => {
  const objects = new Map<string, Buffer>();
  const contentOf = (key: string): Buffer => objects.get(key) ?? Buffer.alloc(0);
  const storage = {
    head: async (key: string) => ({ size: contentOf(key).length }),
    readRange: async (key: string, byteCount: number) => contentOf(key).subarray(0, byteCount),
    readStream: async (key: string) =>
      Object.assign(Readable.from([contentOf(key)]), { close: () => undefined }),
    delete: async (key: string) => {
      objects.delete(key);
    },
  };
  let redis: StartedRedisContainer;
  let scanner: Server;
  let database: TestDatabase;
  let prisma: PrismaService;
  let worker: TestingModule;

  beforeAll(async () => {
    [redis, scanner, database] = await Promise.all([
      new RedisContainer(composeServiceImage('redis-queue')).start(),
      startCleanScanner(),
      createMigratedTestDatabase(),
    ]);
    vi.stubEnv('DB_PASSWORD_FILE', '');
    vi.stubEnv('DATABASE_URL', database.url);
    prisma = new PrismaService();
    await prisma.onModuleInit();
    vi.stubEnv('DATABASE_URL', workerRoleUrl(database.url));
    vi.stubEnv('DATABASE_DIRECT_URL', '');
    vi.stubEnv('REDIS_QUEUE_HOST', redis.getHost());
    vi.stubEnv('REDIS_QUEUE_PORT', String(redis.getFirstMappedPort()));
    vi.stubEnv('REDIS_QUEUE_PASSWORD', undefined);
    vi.stubEnv('MALWARE_SCANNER_ENABLED', 'true');
    vi.stubEnv('MALWARE_SCANNER_HOST', LOOPBACK);
    vi.stubEnv('MALWARE_SCANNER_PORT', String((scanner.address() as AddressInfo).port));
    const { AppModule } = await import('./app.module');
    worker = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(STORAGE_PORT)
      .useValue(storage)
      .overrideProvider(LivenessProbeService)
      .useValue({})
      .compile();
    await worker.init();
  }, 90_000);

  afterAll(async () => {
    try {
      await worker?.close();
    } finally {
      vi.unstubAllEnvs();
      await prisma?.onApplicationShutdown();
      await database?.drop();
      scanner?.close();
      await redis?.stop();
    }
  });

  async function verify(content: Buffer) {
    const id = generateId();
    const request: UploadVerificationRequest = {
      organizationId: generateId(),
      key: `files/${id}.png`,
      bucket: BUCKET,
      declaredContentType: 'image/png',
    };
    objects.set(request.key, content);
    await prisma.db.storedFile.create({
      data: {
        id,
        organizationId: request.organizationId,
        userId: generateId(),
        sourceKey: `uploads/${id}.png`,
        key: request.key,
        bucket: BUCKET,
        contentType: request.declaredContentType,
        size: content.length,
        etag: id,
        status: 'VERIFYING',
      },
    });
    const queue = worker.get<Queue<UploadVerificationRequest>>(
      getQueueToken(QUEUE_NAMES.UPLOAD_VERIFICATION),
      { strict: false },
    );
    await queue.add(BULL_JOB_NAMES.VERIFY_MAGIC_BYTES, request);

    return vi.waitFor(async () => {
      const file = await prisma.db.storedFile.findUniqueOrThrow({ where: { id } });
      expect(file.status).not.toBe('VERIFYING');
      return file;
    }, VERIFICATION_TIMEOUT_MS);
  }

  it('publishes a clean upload with the privileges of the worker role', async () => {
    const file = await verify(PNG);

    expect(file).toMatchObject({ status: 'READY', scanOutcome: 'CLEAN', failureReason: null });
    expect(objects.has(file.key)).toBe(true);
  });

  it('rejects an upload with a false content type and deletes the object', async () => {
    const file = await verify(NOT_A_PNG);

    expect(file).toMatchObject({ status: 'REJECTED', scanOutcome: null });
    await vi.waitFor(() => expect(objects.has(file.key)).toBe(false));
  });
}, 90_000);
