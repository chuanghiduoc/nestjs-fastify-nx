import { randomUUID } from 'node:crypto';
import { createServer, type AddressInfo, type Server } from 'node:net';
import { Readable } from 'node:stream';
import { setTimeout as sleep } from 'node:timers/promises';
import { getQueueToken } from '@nestjs/bullmq';
import { Test, type TestingModule } from '@nestjs/testing';
import { RedisContainer, type StartedRedisContainer } from '@testcontainers/redis';
import * as Sentry from '@sentry/nestjs';
import type { Job, Queue } from 'bullmq';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { STORAGE_PORT } from '@nestjs-fastify-nx/core';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import { MailAdapter } from '@nestjs-fastify-nx/infra/mail';
import { LivenessProbeService, startSentry } from '@nestjs-fastify-nx/infra/observability';
import { dlqNameFor } from '@nestjs-fastify-nx/infra/redis';
import type { UploadVerificationRequest } from '@nestjs-fastify-nx/modules/upload';
import {
  BULL_JOB_NAMES,
  generateId,
  QUEUE_NAMES,
  type EmailNotificationPayload,
} from '@nestjs-fastify-nx/shared';
import {
  composeServiceImage,
  createMigratedTestDatabase,
  startRecordingServer,
  workerRoleUrl,
  type RecordingServer,
  type TestDatabase,
} from '@nestjs-fastify-nx/testing';

const LOOPBACK = '127.0.0.1';
const BUCKET = 'uploads';
const VERIFICATION_TIMEOUT_MS = 20_000;
const SETTLE_TIMEOUT_MS = 20_000;
const SENTRY_FLUSH_TIMEOUT_MS = 5_000;
const WAITING_JOBS = 20;
const UPLOAD_CONCURRENCY = 2;
const HEAD_DELAY_MS = 20;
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
  let running = 0;
  let mostRunning = 0;
  const storage = {
    head: async (key: string) => {
      running += 1;
      mostRunning = Math.max(mostRunning, running);
      await sleep(HEAD_DELAY_MS);
      running -= 1;
      return { size: contentOf(key).length };
    },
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
  let sentry: RecordingServer;
  let waitingJobs: Job[];

  beforeAll(async () => {
    [redis, scanner, database, sentry] = await Promise.all([
      new RedisContainer(composeServiceImage('redis-queue')).start(),
      startCleanScanner(),
      createMigratedTestDatabase(),
      startRecordingServer(),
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
    vi.stubEnv('SENTRY_DSN', `http://public@${sentry.host}/1`);
    vi.stubEnv('SENTRY_TRACES_SAMPLE_RATE', '0');
    await import('./processors/upload-verification.processor');
    vi.stubEnv('WORKER_UPLOAD_CONCURRENCY', String(UPLOAD_CONCURRENCY));
    const { AppModule } = await import('./app.module');
    startSentry({ serviceName: 'worker', reportsRepeatedErrors: true });
    worker = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(STORAGE_PORT)
      .useValue(storage)
      .overrideProvider(LivenessProbeService)
      .useValue({})
      .compile();
    waitingJobs = await Promise.all(
      Array.from({ length: WAITING_JOBS }, async () => (await requestVerification(PNG)).job),
    );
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
      await Sentry.close(SENTRY_FLUSH_TIMEOUT_MS);
      await sentry?.close();
    }
  });

  function queueOf<T>(name: string): Queue<T> {
    return worker.get<Queue<T>>(getQueueToken(name), { strict: false });
  }

  async function requestVerification(content: Buffer) {
    const id = generateId();
    const request: UploadVerificationRequest = {
      organizationId: generateId(),
      key: `files/${id}.png`,
      bucket: BUCKET,
      declaredContentType: 'image/png',
    };
    objects.set(request.key, content);
    await prisma.db.orm.public.StoredFile.create({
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
    });
    const job = await queueOf<UploadVerificationRequest>(QUEUE_NAMES.UPLOAD_VERIFICATION).add(
      BULL_JOB_NAMES.VERIFY_MAGIC_BYTES,
      request,
    );
    return { id, job };
  }

  async function verify(content: Buffer) {
    const { id } = await requestVerification(content);

    return vi.waitFor(async () => {
      const file = await prisma.db.orm.public.StoredFile.where({ id }).firstOrThrow();
      expect(file.status).not.toBe('VERIFYING');
      return file;
    }, VERIFICATION_TIMEOUT_MS);
  }

  async function settled(job: Job): Promise<Job> {
    return vi.waitFor(async () => {
      const current = await queueOf(job.queueName).getJob(String(job.id));
      expect(current?.finishedOn).toBeDefined();
      return current as Job;
    }, SETTLE_TIMEOUT_MS);
  }

  async function reportsOf(job: Job): Promise<string[]> {
    await Sentry.flush(SENTRY_FLUSH_TIMEOUT_MS);
    return sentry.bodies.filter((body) => body.includes(`"jobId":"${job.id}"`));
  }

  function sendEmail(email: EmailNotificationPayload): Promise<Job> {
    return queueOf<EmailNotificationPayload>(QUEUE_NAMES.EMAIL_NOTIFICATION).add(
      BULL_JOB_NAMES.AUTH_EMAIL,
      email,
      { backoff: 0 },
    );
  }

  it('completes the jobs that waited for the start on their first attempt', async () => {
    const jobs = await Promise.all(waitingJobs.map(settled));

    expect(jobs.map(({ attemptsMade, failedReason }) => ({ attemptsMade, failedReason }))).toEqual(
      Array.from({ length: WAITING_JOBS }, () => ({ attemptsMade: 1, failedReason: undefined })),
    );
  });

  it('never runs more of the waiting jobs at once than the validated concurrency', async () => {
    await Promise.all(waitingJobs.map(settled));

    expect(mostRunning).toBe(UPLOAD_CONCURRENCY);
  });

  it('reports a job that failed for good one time, without the recipient or the secret link', async () => {
    const recipient = `${randomUUID()}@example.test`;
    const secret = randomUUID();
    const link = `https://app.example.test/reset?token=${secret}`;
    const send = vi.spyOn(worker.get(MailAdapter, { strict: false }), 'send');
    send.mockImplementation(() => Promise.reject(new Error(`550 <${recipient}> refused ${link}`)));
    const job = await settled(
      await sendEmail({ to: recipient, subject: 'Reset', body: `<a href="${link}">Reset</a>` }),
    );
    const attempts = send.mock.calls.length;
    send.mockRestore();

    const reports = await reportsOf(job);

    expect(attempts).toBe(3);
    expect(reports).toHaveLength(1);
    expect(reports[0]).toContain('550 <[REDACTED_EMAIL]> refused');
    expect(reports[0]).toContain(`"queue":"${QUEUE_NAMES.EMAIL_NOTIFICATION}"`);
    expect(reports[0]).toContain(`"jobName":"${BULL_JOB_NAMES.AUTH_EMAIL}"`);
    expect(reports[0]).not.toContain(recipient);
    expect(reports[0]).not.toContain(secret);
  });

  it('reports each job when several fail for good with the same error', async () => {
    const send = vi.spyOn(worker.get(MailAdapter, { strict: false }), 'send');
    send.mockImplementation(() => Promise.reject(new Error('smtp is down')));
    const jobs: Job[] = [];
    for (const subject of ['First', 'Second']) {
      jobs.push(await settled(await sendEmail({ to: 'person@example.test', subject, body: 'x' })));
    }
    send.mockRestore();

    for (const job of jobs) await expect(reportsOf(job)).resolves.toHaveLength(1);
  });

  it('does not report a failure that a retry repaired', async () => {
    const send = vi.spyOn(worker.get(MailAdapter, { strict: false }), 'send');
    send.mockRejectedValueOnce(new Error('smtp is busy')).mockResolvedValue(undefined);
    const job = await settled(
      await sendEmail({ to: 'person@example.test', subject: 'Welcome', body: 'x' }),
    );
    send.mockRestore();

    expect(job).toMatchObject({ attemptsMade: 2 });
    expect(await job.isCompleted()).toBe(true);
    await expect(reportsOf(job)).resolves.toEqual([]);
  });

  it.each(Object.values(QUEUE_NAMES))(
    'copies a poison job of %s to its dead letters',
    async (name) => {
      const job = await settled(await queueOf(name).add('poison', {}));

      await vi.waitFor(
        async () => expect(await queueOf(dlqNameFor(name)).getJob(`dlq__${job.id}`)).toBeDefined(),
        SETTLE_TIMEOUT_MS,
      );
      await expect(reportsOf(job)).resolves.toHaveLength(1);
    },
  );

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
