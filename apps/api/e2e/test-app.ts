import { Test } from '@nestjs/testing';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import Redis from 'ioredis';
import { closeQuietly } from '@nestjs-fastify-nx/infra/redis';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import { DatabaseCleaner } from '@nestjs-fastify-nx/testing';
import { STORAGE_PORT, type StoragePort } from '@nestjs-fastify-nx/core';
import { AppModule } from '../src/app/app.module';
import { configureHttpApp, createHttpAdapter } from '../src/bootstrap/configure-http-app';
import { REDIS_DB } from '../src/common/redis/api-redis.factory';

// In-process stub — e2e covers controller logic, not the S3 wire format.
// Real S3 paths are unit-tested in s3-storage.adapter.spec.ts.
const e2eObjects = new Map<
  string,
  { body: Buffer; contentType: string; bucket: string; etag: string }
>();

export function seedE2eStorageObject(key: string, body: Buffer, contentType: string): void {
  e2eObjects.set(key, { body, contentType, bucket: 'uploads', etag: '"e2e-etag"' });
}

const e2eStorageStub: StoragePort = {
  uploadStream: async (key, stream, options) => {
    const chunks: Buffer[] = [];
    for await (const value of stream) {
      options.signal?.throwIfAborted();
      chunks.push(Buffer.from(value as Uint8Array));
    }
    const body = Buffer.concat(chunks);
    seedE2eStorageObject(key, body, options.contentType ?? 'application/octet-stream');
    return { key, bucket: options.bucket ?? 'uploads', size: body.length };
  },
  presignUpload: async (key, options) => ({
    url: 'http://e2e-stub/uploads',
    fields: { key, 'Content-Type': options.contentType },
    key,
    bucket: options.bucket ?? 'uploads',
    expiresAt: new Date(Date.now() + 300_000).toISOString(),
    maxBytes: options.maxBytes,
  }),
  // head() returns null for any key — confirm tests rely on this for the 404 path.
  head: async (key) => {
    const object = e2eObjects.get(key);
    return object
      ? {
          contentType: object.contentType,
          size: object.body.length,
          bucket: object.bucket,
          etag: object.etag,
        }
      : null;
  },
  getSignedUrl: async (key) => `http://e2e-stub/signed/${key}`,
  delete: async (key) => {
    e2eObjects.delete(key);
  },
  finalize: async (sourceKey, finalKey) => {
    const source = e2eObjects.get(sourceKey);
    if (!source) throw new Error('source object missing');
    e2eObjects.set(finalKey, source);
    e2eObjects.delete(sourceKey);
  },
  readRange: async (key, byteCount) =>
    e2eObjects.get(key)?.body.subarray(0, byteCount) ?? Buffer.alloc(0),
  readStream: async (key) => {
    const body = e2eObjects.get(key)?.body ?? Buffer.alloc(0);
    return {
      async *[Symbol.asyncIterator]() {
        yield body;
      },
      close() {
        /* In-memory data has no external resource. */
      },
    };
  },
};

// Allowed cross-origin used to assert CORS headers survive the Better Auth hijack path.
export { E2E_CORS_ORIGIN } from './e2e-environment';

export interface TestAppContext {
  app: NestFastifyApplication;
  cleaner: DatabaseCleaner;
  prisma: PrismaService;
}

async function connectAdminDatabase(url: string): Promise<PrismaService> {
  process.env['DATABASE_URL'] = url;
  const prisma = new PrismaService();
  await prisma.onModuleInit();
  return prisma;
}

let sharedApp: Promise<TestAppContext> | undefined;
let closingSharedApp: Promise<void> | undefined;
let throttlerRedis: Redis | undefined;
let authRateLimitRedis: Redis | undefined;

function closeSharedApp(): Promise<void> {
  if (!sharedApp) return Promise.resolve();
  closingSharedApp ??= sharedApp
    .then((ctx) => ctx.app.close())
    .catch(() => undefined)
    .finally(() => {
      sharedApp = undefined;
    });
  return closingSharedApp;
}

process.once('beforeExit', () => {
  void Promise.allSettled([closeSharedApp(), closeThrottlerRedis()]);
});

// Runs the same HTTP configuration as main.ts, without the dev logger and Swagger. The fixed settings
// are in vite.e2e.config.ts, because ConfigModule reads the environment when AppModule is imported.
// Postgres + Redis are spun up once by global-setup.ts.
export function createTestApp(): Promise<TestAppContext> {
  sharedApp ??= bootstrapTestApp();
  return sharedApp;
}

async function bootstrapTestApp(): Promise<TestAppContext> {
  const dbUrl = process.env['E2E_DATABASE_URL'];
  const adminDbUrl = process.env['E2E_ADMIN_DATABASE_URL'];
  const redisHost = process.env['E2E_REDIS_HOST'];
  const redisPort = process.env['E2E_REDIS_PORT'];

  if (!dbUrl || !adminDbUrl || !redisHost || !redisPort) {
    throw new Error(
      'E2E container env vars not set. Ensure global-setup.ts ran via Vitest globalSetup.',
    );
  }

  const prisma = await connectAdminDatabase(adminDbUrl);
  process.env['DATABASE_URL'] = dbUrl;
  process.env['REDIS_CACHE_HOST'] = redisHost;
  process.env['REDIS_CACHE_PORT'] = redisPort;
  process.env['REDIS_QUEUE_HOST'] = redisHost;
  process.env['REDIS_QUEUE_PORT'] = redisPort;
  delete process.env['REDIS_CACHE_PASSWORD'];
  delete process.env['REDIS_QUEUE_PASSWORD'];

  const moduleRef = await Test.createTestingModule({
    imports: [AppModule],
  })
    // Override S3 adapter — no object-storage container in e2e; controller-level tests
    // only need head()=null / presign-roundtrip behaviour.
    .overrideProvider(STORAGE_PORT)
    .useValue(e2eStorageStub)
    .compile();

  const app = moduleRef.createNestApplication<NestFastifyApplication>(createHttpAdapter());
  const fastify = app.getHttpAdapter().getInstance();
  fastify.addHook('onClose', () => prisma.onApplicationShutdown());

  const rateLimitRedis = new Redis({
    host: redisHost,
    port: Number(redisPort),
    db: REDIS_DB.RATE_LIMIT,
  });
  authRateLimitRedis = rateLimitRedis;
  await rateLimitRedis.flushdb();
  fastify.addHook('onClose', () => {
    authRateLimitRedis = undefined;
    return closeQuietly(rateLimitRedis);
  });

  await configureHttpApp(app);
  await app.init();
  await fastify.ready();

  const cleaner = new DatabaseCleaner(adminDbUrl ?? dbUrl);
  return { app, cleaner, prisma };
}

// Joins multiple Set-Cookie values into one Cookie request header. Better Auth
// returns several cookies (session_token + dont_remember + …); supertest's
// .set('Cookie', value) replaces, so the helper concatenates name=value pairs.
// The NestJS throttler counts per IP in Redis db 1, so every spec in a run shares one budget and a
// spec that uploads a lot silently 429s whichever spec happens to run next. Clearing that db keeps
// specs independent of execution order without weakening the limits the app actually ships.
export async function resetRateLimitBudget(): Promise<void> {
  throttlerRedis ??= new Redis({
    host: process.env['E2E_REDIS_HOST'],
    port: Number(process.env['E2E_REDIS_PORT']),
    db: 1,
  });
  await Promise.all([throttlerRedis.flushdb(), authRateLimitRedis?.flushdb()]);
}

async function closeThrottlerRedis(): Promise<void> {
  if (!throttlerRedis) return;
  const redis = throttlerRedis;
  throttlerRedis = undefined;
  await redis.quit().catch(() => redis.disconnect());
}

export function cookieHeaderFromSetCookies(setCookieHeader: string | string[] | undefined): string {
  if (!setCookieHeader) return '';
  const headers = Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader];
  return headers
    .map((line) => line.split(';')[0])
    .filter(Boolean)
    .join('; ');
}
