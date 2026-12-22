import { describe, it, expect, beforeEach, vi } from 'vitest';
import { DatabaseHeartbeatService } from './database-heartbeat.service';
import type { PrismaService } from './prisma.service';

/** Minimal PrismaService mock that covers the methods used by DatabaseHeartbeatService. */
function makePrismaMock() {
  const client = { $queryRaw: vi.fn() };
  return { writeTarget: () => client } as unknown as PrismaService;
}

describe('DatabaseHeartbeatService', () => {
  let heartbeat: DatabaseHeartbeatService;
  let prisma: ReturnType<typeof makePrismaMock>;

  beforeEach(() => {
    prisma = makePrismaMock();
    heartbeat = new DatabaseHeartbeatService(prisma);
  });

  it('calls $queryRaw to ping the database', async () => {
    vi.mocked(prisma.writeTarget().$queryRaw).mockResolvedValue([{ '?column?': 1 }]);

    await heartbeat.ping();

    expect(prisma.writeTarget().$queryRaw).toHaveBeenCalledOnce();
  });

  it('does not throw when $queryRaw fails (error is only logged)', async () => {
    vi.mocked(prisma.writeTarget().$queryRaw).mockRejectedValue(new Error('Connection refused'));

    await expect(heartbeat.ping()).resolves.toBeUndefined();
  });

  it('skips a tick while the previous ping is still in flight', async () => {
    vi.mocked(prisma.writeTarget().$queryRaw).mockReturnValue(
      new Promise(() => undefined) as unknown as ReturnType<
        ReturnType<PrismaService['writeTarget']>['$queryRaw']
      >,
    );

    void heartbeat.ping();
    await heartbeat.ping();

    expect(prisma.writeTarget().$queryRaw).toHaveBeenCalledOnce();
  });
});
