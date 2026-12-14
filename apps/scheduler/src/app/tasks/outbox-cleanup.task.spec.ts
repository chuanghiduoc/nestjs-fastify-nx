import { describe, it, expect, beforeEach, vi } from 'vitest';
import { OutboxCleanupTask } from './outbox-cleanup.task';
import { BatchedPurgeRunner } from './batched-purge.runner';
import type { PrismaService } from '@nestjs-fastify-nx/infra/database';

function makePrismaMock() {
  return {
    db: {
      $executeRawUnsafe: vi.fn(),
    },
  } as unknown as PrismaService;
}

describe('OutboxCleanupTask', () => {
  let task: OutboxCleanupTask;
  let prisma: ReturnType<typeof makePrismaMock>;
  let purgeRunner: BatchedPurgeRunner;

  beforeEach(() => {
    prisma = makePrismaMock();
    purgeRunner = new BatchedPurgeRunner(prisma);
    task = new OutboxCleanupTask(prisma, { isLeader: () => true } as never, purgeRunner);
  });

  describe('purgeOldOutboxEvents', () => {
    it('issues DELETE with processedAt IS NOT NULL and createdAt age filter', async () => {
      vi.mocked(prisma.db.$executeRawUnsafe).mockResolvedValue(0);

      await task.purgeOldOutboxEvents();

      expect(prisma.db.$executeRawUnsafe).toHaveBeenCalledOnce();

      const [sql] = vi.mocked(prisma.db.$executeRawUnsafe).mock.calls[0] as [string, ...unknown[]];
      expect(sql).toMatch(/"processedAt" IS NOT NULL/);
      expect(sql).toMatch(/"createdAt" < NOW\(\) - \(\$1 \|\| ' days'\)::interval/);
      expect(sql).toMatch(/LIMIT \$2/);
    });
  });

  describe('purgeParkedOutboxEvents', () => {
    it('deletes only rows with exhausted attempts, NULL processedAt, past the parked cutoff', async () => {
      const db = prisma.db as unknown as { $queryRawUnsafe: ReturnType<typeof vi.fn> };
      db.$queryRawUnsafe = vi.fn().mockResolvedValue([]);

      await task.purgeParkedOutboxEvents();

      const [sql, maxAttempts, cutoffDays] = db.$queryRawUnsafe.mock.calls[0] as unknown as [
        string,
        number,
        string,
      ];
      expect(sql).toMatch(/"processedAt" IS NULL/);
      expect(sql).toMatch(/attempts >= \$1/);
      expect(sql).toMatch(/"nextAttemptAt" IS NULL OR "nextAttemptAt" <= NOW\(\)/);
      expect(maxAttempts).toBe(10);
      expect(Number(cutoffDays)).toBe(30);
      expect(db.$queryRawUnsafe).toHaveBeenCalledOnce();
    });

    it('stops looping when RETURNING yields no rows', async () => {
      const db = prisma.db as unknown as { $queryRawUnsafe: ReturnType<typeof vi.fn> };
      db.$queryRawUnsafe = vi
        .fn()
        .mockResolvedValueOnce([
          { id: 'r1', eventType: 'users.registered', attempts: 10, lastError: 'x' },
        ])
        .mockResolvedValueOnce([]);

      await task.purgeParkedOutboxEvents();

      expect(db.$queryRawUnsafe).toHaveBeenCalledTimes(2);
    });

    it('logs each dropped row with its identity before returning', async () => {
      const db = prisma.db as unknown as { $queryRawUnsafe: ReturnType<typeof vi.fn> };
      db.$queryRawUnsafe = vi.fn().mockResolvedValue([
        { id: 'row-1', eventType: 'users.registered', attempts: 10, lastError: 'schema drift' },
        { id: 'row-2', eventType: 'organizations.created', attempts: 12, lastError: null },
      ]);
      const logSpy = vi.spyOn(task['logger'], 'warn');

      await task.purgeParkedOutboxEvents();

      expect(logSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          outboxId: 'row-1',
          eventType: 'users.registered',
          lastError: 'schema drift',
        }),
        'Dropping permanently-parked outbox row past its retention window',
      );
      expect(logSpy).toHaveBeenCalledWith(
        expect.objectContaining({ outboxId: 'row-2' }),
        'Dropping permanently-parked outbox row past its retention window',
      );
    });

    it('does not throw when $queryRawUnsafe fails mid-run', async () => {
      const db = prisma.db as unknown as { $queryRawUnsafe: ReturnType<typeof vi.fn> };
      db.$queryRawUnsafe = vi.fn().mockRejectedValue(new Error('DB connection lost'));
      const errorSpy = vi.spyOn(task['logger'], 'error');

      await expect(task.purgeParkedOutboxEvents()).resolves.toBeUndefined();
      expect(errorSpy).toHaveBeenCalledOnce();
    });
  });
});
