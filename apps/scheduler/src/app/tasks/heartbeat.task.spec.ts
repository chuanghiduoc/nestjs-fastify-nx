import { describe, it, expect, beforeEach, vi } from 'vitest';
import { HeartbeatTask } from './heartbeat.task';
import type { PrismaService } from '@nestjs-fastify-nx/infra/database';

/** Minimal PrismaService mock that covers the methods used by HeartbeatTask. */
function makePrismaMock() {
  const client = { $queryRaw: vi.fn() };
  return { writeTarget: () => client } as unknown as PrismaService;
}

describe('HeartbeatTask', () => {
  let task: HeartbeatTask;
  let prisma: ReturnType<typeof makePrismaMock>;

  beforeEach(() => {
    prisma = makePrismaMock();
    task = new HeartbeatTask(prisma);
  });

  it('calls $queryRaw to ping the database', async () => {
    vi.mocked(prisma.writeTarget().$queryRaw).mockResolvedValue([{ '?column?': 1 }]);

    await task.ping();

    expect(prisma.writeTarget().$queryRaw).toHaveBeenCalledOnce();
  });

  it('does not throw when $queryRaw fails (error is only logged)', async () => {
    vi.mocked(prisma.writeTarget().$queryRaw).mockRejectedValue(new Error('Connection refused'));

    await expect(task.ping()).resolves.toBeUndefined();
  });
});
