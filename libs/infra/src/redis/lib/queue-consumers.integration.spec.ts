import { ConfigModule } from '@nestjs/config';
import { getQueueToken, Processor, WorkerHost } from '@nestjs/bullmq';
import { Test, type TestingModule } from '@nestjs/testing';
import { RedisContainer, type StartedRedisContainer } from '@testcontainers/redis';
import { UnrecoverableError, Worker, type Queue } from 'bullmq';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { QUEUE_NAMES } from '@nestjs-fastify-nx/shared';
import { composeServiceImage } from '@nestjs-fastify-nx/testing';
import { DeadLetterModule } from './dead-letter.module';
import { QueueConsumers } from './queue-consumers';
import { RedisQueueModule } from './redis-queue.module';

const EMAIL = QUEUE_NAMES.EMAIL_NOTIFICATION;
const REPLICAS = 2;
const SETTLE = { timeout: 15_000, interval: 50 };
const LATE_REPORT_MS = 500;

@Processor(EMAIL, { stalledInterval: 300, maxStalledCount: 0 })
class FailingProcessor extends WorkerHost {
  async process(job: { name: string }): Promise<void> {
    if (job.name === 'poison') throw new UnrecoverableError('poison');
    throw new Error('down');
  }
}

describe('reports of failed jobs on a real Redis with two worker replicas', () => {
  const report = vi.fn();
  let redis: StartedRedisContainer;
  let replicas: TestingModule[];
  let queue: Queue;

  beforeAll(async () => {
    redis = await new RedisContainer(composeServiceImage('redis-queue')).start();
    const env = {
      REDIS_QUEUE_HOST: redis.getHost(),
      REDIS_QUEUE_PORT: redis.getMappedPort(6379),
      REDIS_QUEUE_PREFIX: 'bull',
    };
    replicas = await Promise.all(
      Array.from({ length: REPLICAS }, () =>
        Test.createTestingModule({
          imports: [
            ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true, load: [() => env] }),
            RedisQueueModule,
            DeadLetterModule.forFeature(EMAIL),
          ],
          providers: [
            FailingProcessor,
            {
              provide: 'SAME_PROCESSOR',
              useFactory: (p: FailingProcessor) => p,
              inject: [FailingProcessor],
            },
          ],
        }).compile(),
      ),
    );
    await Promise.all(replicas.map((replica) => replica.init()));
    queue = replicas[0].get<Queue>(getQueueToken(EMAIL), { strict: false });
    await vi.waitFor(() => queue.getJobCounts('waiting'), SETTLE);
  });

  beforeEach(() => report.mockClear());

  afterAll(async () => {
    await Promise.all((replicas ?? []).map((replica) => replica.close()));
    await redis?.stop();
  });

  async function reportsAfter(jobId: string): Promise<unknown[][]> {
    await vi.waitFor(async () => {
      expect(await (await queue.getJob(jobId))?.isFailed()).toBe(true);
      expect(report).toHaveBeenCalled();
    }, SETTLE);
    await new Promise((resolve) => setTimeout(resolve, LATE_REPORT_MS));
    return report.mock.calls;
  }

  it('takes no job before the start, then reports a job that stalled past the limit one time', async () => {
    await queue.add('stuck', {}, { jobId: 'stuck', attempts: 3 });
    const dead = new Worker(EMAIL, async () => undefined, {
      connection: {
        host: redis.getHost(),
        port: redis.getMappedPort(6379),
        maxRetriesPerRequest: null,
      },
      autorun: false,
      lockDuration: 300,
    });
    const taken = await dead.getNextJob('dead-worker');
    await dead.close(true);
    expect(taken?.id).toBe('stuck');

    for (const replica of replicas) replica.get(QueueConsumers, { strict: false }).start(report);

    await expect(reportsAfter('stuck')).resolves.toEqual([
      [
        expect.objectContaining({ message: 'job stalled more than allowable limit' }),
        { queue: EMAIL, jobName: 'stuck', jobId: 'stuck' },
      ],
    ]);
  });

  it.each([
    ['uses all its attempts', 'flaky', 'down'],
    ['fails without a retry', 'poison', 'poison'],
  ])('reports a job that %s one time', async (_case, name, message) => {
    await queue.add(name, { to: 'person@example.test' }, { jobId: name, attempts: 3, backoff: 0 });

    await expect(reportsAfter(name)).resolves.toEqual([
      [expect.objectContaining({ message }), { queue: EMAIL, jobName: name, jobId: name }],
    ]);
  });
});
