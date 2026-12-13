import type Redis from 'ioredis';
import type { Queue } from 'bullmq';
import { withTimeout } from '@nestjs-fastify-nx/shared';

const CLOSE_TIMEOUT_MS = 2_000;

export async function closeQuietly(client: Redis): Promise<void> {
  try {
    await withTimeout(client.quit(), CLOSE_TIMEOUT_MS, 'Redis quit');
  } catch {
    client.disconnect();
  }
}

export async function closeQueueQuietly(queue: Pick<Queue, 'close' | 'disconnect'>): Promise<void> {
  try {
    await withTimeout(queue.close(), CLOSE_TIMEOUT_MS, 'Queue close');
  } catch {
    await withTimeout(queue.disconnect(), CLOSE_TIMEOUT_MS, 'Queue disconnect').catch(
      () => undefined,
    );
  }
}
