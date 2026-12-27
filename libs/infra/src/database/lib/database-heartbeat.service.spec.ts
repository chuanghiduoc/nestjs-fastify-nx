import { describe, it, expect, beforeEach, vi } from 'vitest';
import { rawSqlStub } from '@nestjs-fastify-nx/testing';
import { DatabaseHeartbeatService } from './database-heartbeat.service';
import type { PrismaService } from './prisma.service';

/** Minimal PrismaService mock that covers the methods used by DatabaseHeartbeatService. */
function makePrismaMock() {
  const client = { raw: rawSqlStub(), query: vi.fn() };
  return { writeTarget: () => client } as unknown as PrismaService;
}

describe('DatabaseHeartbeatService', () => {
  let heartbeat: DatabaseHeartbeatService;
  let prisma: ReturnType<typeof makePrismaMock>;

  beforeEach(() => {
    prisma = makePrismaMock();
    heartbeat = new DatabaseHeartbeatService(prisma);
  });

  it('queries the database', async () => {
    vi.mocked(prisma.writeTarget().query).mockResolvedValue([{ alive: 1 }]);

    await heartbeat.ping();

    expect(prisma.writeTarget().query).toHaveBeenCalledOnce();
  });

  it('does not throw when the query fails (error is only logged)', async () => {
    vi.mocked(prisma.writeTarget().query).mockRejectedValue(new Error('Connection refused'));

    await expect(heartbeat.ping()).resolves.toBeUndefined();
  });

  it('skips a tick while the previous ping is still in flight', async () => {
    vi.mocked(prisma.writeTarget().query).mockReturnValue(
      new Promise(() => undefined) as unknown as ReturnType<
        ReturnType<PrismaService['writeTarget']>['query']
      >,
    );

    void heartbeat.ping();
    await heartbeat.ping();

    expect(prisma.writeTarget().query).toHaveBeenCalledOnce();
  });
});
