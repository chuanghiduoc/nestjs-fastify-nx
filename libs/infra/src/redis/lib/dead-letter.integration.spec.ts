import { ConfigModule } from '@nestjs/config';
import { getQueueToken } from '@nestjs/bullmq';
import { Test, type TestingModule } from '@nestjs/testing';
import { RedisContainer, type StartedRedisContainer } from '@testcontainers/redis';
import { UnrecoverableError, Worker, type Job, type Queue } from 'bullmq';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { QUEUE_NAMES } from '@nestjs-fastify-nx/shared';
import { composeServiceImage } from '@nestjs-fastify-nx/testing';
import { DeadLetterModule, dlqNameFor } from './dead-letter.module';
import { DeadLetterMonitorService } from './dead-letter-monitor.service';
import { dlqJobIdFor, type DeadLetterEnvelope } from './dead-letter-router';
import { QueueConsumers } from './queue-consumers';
import { RedisQueueModule } from './redis-queue.module';

const EMAIL = QUEUE_NAMES.EMAIL_NOTIFICATION;
const UPLOAD = QUEUE_NAMES.UPLOAD_VERIFICATION;

describe('dead letters and producers on a real Redis', () => {
  let redis: StartedRedisContainer;
  let stopped = false;
  let moduleRef: TestingModule;
  let email: Queue;
  let emailDlq: Queue;
  let monitor: DeadLetterMonitorService;
  const workers: Worker[] = [];
  const connection = () => ({
    host: redis.getHost(),
    port: redis.getMappedPort(6379),
    maxRetriesPerRequest: null,
  });

  beforeAll(async () => {
    redis = await new RedisContainer(composeServiceImage('redis-queue')).start();
    const env = {
      REDIS_QUEUE_HOST: redis.getHost(),
      REDIS_QUEUE_PORT: redis.getMappedPort(6379),
      REDIS_QUEUE_PREFIX: 'bull',
    };
    moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true, load: [() => env] }),
        RedisQueueModule,
        DeadLetterModule.forFeature(EMAIL),
      ],
      providers: [DeadLetterMonitorService],
    }).compile();
    await moduleRef.init();
    moduleRef.get(QueueConsumers, { strict: false }).start(vi.fn());
    email = moduleRef.get<Queue>(getQueueToken(EMAIL), { strict: false });
    emailDlq = moduleRef.get<Queue>(getQueueToken(dlqNameFor(EMAIL)), { strict: false });
    monitor = moduleRef.get(DeadLetterMonitorService);
    await vi.waitFor(() => email.getJobCounts('waiting'), { timeout: 10_000, interval: 50 });
  });

  afterEach(async () => {
    await Promise.all(workers.splice(0).map((worker) => worker.close(true)));
  });

  afterAll(async () => {
    await moduleRef?.close();
    if (!stopped) await redis?.stop();
  });

  function work(queue: string, process: (job: Job) => Promise<void>, options = {}): Worker {
    const worker = new Worker(queue, process, {
      connection: connection(),
      prefix: 'bull',
      ...options,
    });
    worker.on('error', () => undefined);
    workers.push(worker);
    return worker;
  }

  async function deadLetter(id: string): Promise<DeadLetterEnvelope | undefined> {
    return (await emailDlq.getJob(dlqJobIdFor(id)))?.data as DeadLetterEnvelope | undefined;
  }

  const once = { attempts: 1 };

  it('routes a job whose worker died and that stalled past the limit', async () => {
    await email.add('welcome-email', { to: 'a@example.com' }, { jobId: 'job__died', attempts: 3 });
    const dead = work(EMAIL, async () => undefined, { autorun: false, lockDuration: 300 });
    await dead.getNextJob('dead-worker');
    work(EMAIL, async () => undefined, {
      stalledInterval: 300,
      maxStalledCount: 0,
    });
    await vi.waitFor(async () => expect(await deadLetter('job__died')).toBeDefined(), {
      timeout: 15_000,
      interval: 100,
    });
  });

  it('routes an unrecoverable failure before the retry budget is used', async () => {
    await email.add(
      'welcome-email',
      { to: 'b@example.com' },
      { jobId: 'job__poison', attempts: 3 },
    );
    work(EMAIL, async () => {
      throw new UnrecoverableError('payload does not match');
    });
    await vi.waitFor(async () => expect(await deadLetter('job__poison')).toBeDefined(), {
      timeout: 10_000,
      interval: 100,
    });
    expect((await deadLetter('job__poison'))?.attemptsMade).toBe(1);
  });

  it('routes a failure that no router saw, then drops it after a later run succeeded', async () => {
    const pair = monitor['pairs'].find(({ source }: { source: Queue }) => source.name === UPLOAD);
    if (!pair) throw new Error('upload pair missing');
    await pair.source.add('verify', { key: 'k' }, { jobId: 'job__unseen', ...once });
    let fail = true;
    work(UPLOAD, async () => {
      if (fail) throw new Error('storage down');
    });
    const job = async () => pair.source.getJob('job__unseen');
    await vi.waitFor(async () => expect(await (await job())?.isFailed()).toBe(true), {
      timeout: 10_000,
    });
    expect(await pair.dlq.getJob(dlqJobIdFor('job__unseen'))).toBeUndefined();
    await monitor.reconcile();
    expect(await pair.dlq.getJob(dlqJobIdFor('job__unseen'))).toBeDefined();
    fail = false;
    await (await job())?.retry('failed');
    await vi.waitFor(async () => expect(await (await job())?.isCompleted()).toBe(true), {
      timeout: 10_000,
    });
    await monitor.reconcile();
    expect(await pair.dlq.getJob(dlqJobIdFor('job__unseen'))).toBeUndefined();
  });

  it('describes the latest failure of a job that failed again after a replay', async () => {
    await email.add('welcome-email', { to: 'c@example.com' }, { jobId: 'job__twice', ...once });
    let reason = 'smtp refused the connection';
    work(EMAIL, async () => {
      throw new Error(reason);
    });
    await vi.waitFor(async () => expect(await deadLetter('job__twice')).toBeDefined(), {
      timeout: 10_000,
    });
    reason = 'mailbox does not exist';
    const job = await email.getJob('job__twice');
    await job?.retry('failed');
    await vi.waitFor(
      async () => expect((await email.getJob('job__twice'))?.failedReason).toBe(reason),
      { timeout: 10_000 },
    );
    await monitor.reconcile();
    const envelope = await deadLetter('job__twice');
    expect(envelope?.failedReason).toBe('mailbox does not exist');
  });

  it('refuses a job quickly while Redis is down instead of holding it', async () => {
    await redis.stop();
    stopped = true;
    const startedAt = Date.now();
    const outcome = await email
      .add('welcome-email', { to: 'd@example.com' }, { jobId: 'offline' })
      .then(
        () => 'accepted',
        (error: Error) => `refused: ${error.message}`,
      );
    expect(outcome).toMatch(/^refused/);
    expect(Date.now() - startedAt).toBeLessThan(3_000);
  });
});
