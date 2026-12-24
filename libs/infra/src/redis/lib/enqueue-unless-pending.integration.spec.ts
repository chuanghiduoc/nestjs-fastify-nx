import { RedisContainer, type StartedRedisContainer } from '@testcontainers/redis';
import { Queue, Worker } from 'bullmq';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { composeServiceImage } from '@nestjs-fastify-nx/testing';
import {
  enqueueUnlessPending,
  type FinishedJobState,
  type UniqueJob,
} from './enqueue-unless-pending';

const JOB_ID = 'unique__1';

interface Work {
  readonly version: number;
}

describe('enqueueUnlessPending on a real Redis', () => {
  let redis: StartedRedisContainer;
  let queue: Queue<Work>;
  const connection = () => ({
    host: redis.getHost(),
    port: redis.getMappedPort(6379),
    maxRetriesPerRequest: null,
  });

  beforeAll(async () => {
    redis = await new RedisContainer(composeServiceImage('redis-queue')).start();
    queue = new Queue<Work>('unique-jobs', { connection: connection() });
  });

  afterEach(() => queue.obliterate({ force: true }));

  afterAll(async () => {
    await queue?.close();
    await redis?.stop();
  });

  const job = (version: number, rerunAfter: readonly FinishedJobState[]): UniqueJob<Work> => ({
    name: 'work',
    data: { version },
    options: { jobId: JOB_ID, attempts: 1 },
    rerunAfter,
  });

  async function finishAs(state: FinishedJobState): Promise<void> {
    await enqueueUnlessPending(queue, job(1, []));
    const worker = new Worker(
      queue.name,
      async () => {
        if (state === 'failed') throw new Error('work failed');
      },
      { connection: connection() },
    );
    worker.on('error', () => undefined);
    await vi.waitFor(async () => expect(await queue.getJobState(JOB_ID)).toBe(state), {
      timeout: 10_000,
      interval: 50,
    });
    await worker.close();
  }

  it('keeps a pending job and its data', async () => {
    await enqueueUnlessPending(queue, job(1, ['completed', 'failed']));
    await enqueueUnlessPending(queue, job(2, ['completed', 'failed']));

    expect(await queue.getWaitingCount()).toBe(1);
    expect((await queue.getJob(JOB_ID))?.data).toEqual({ version: 1 });
  });

  it.each<FinishedJobState>(['completed', 'failed'])(
    'runs a %s job again with the new data and all its attempts',
    async (state) => {
      await finishAs(state);

      await enqueueUnlessPending(queue, job(2, [state]));

      expect(await queue.getJobState(JOB_ID)).toBe('waiting');
      expect(await queue.getJob(JOB_ID)).toMatchObject({ data: { version: 2 }, attemptsMade: 0 });
    },
  );

  it('leaves a finished job when its state is not in rerunAfter', async () => {
    await finishAs('completed');

    await enqueueUnlessPending(queue, job(2, ['failed']));

    expect(await queue.getJobState(JOB_ID)).toBe('completed');
  });

  it('runs a failed job once when several callers enqueue it at the same time', async () => {
    await finishAs('failed');

    await Promise.all(
      [2, 2, 2].map((version) => enqueueUnlessPending(queue, job(version, ['failed']))),
    );

    expect(await queue.getWaitingCount()).toBe(1);
  });
});
