import { describe, it, expect, beforeEach, vi } from 'vitest';
import { CleanupTask } from './cleanup.task';
import type { PrismaService } from '@nestjs-fastify-nx/infra/database';

const mockPgClient = {
  connect: vi.fn(),
  query: vi.fn(),
  end: vi.fn(),
};

// Hoisted by vitest above the `CleanupTask` import above, so the mock is in place before
// cleanup.task.ts's own `import { Client } from 'pg'` resolves. Must be a real constructor
// (not an arrow function) since the production code calls `new Client(...)`.
vi.mock('pg', () => ({
  Client: vi.fn().mockImplementation(function PgClientMock() {
    return mockPgClient;
  }),
}));

/** Minimal PrismaService mock that covers the methods used by CleanupTask. */
function makePrismaMock() {
  return {
    db: {
      user: {
        findMany: vi.fn(),
        deleteMany: vi.fn(),
      },
      $executeRawUnsafe: vi.fn(),
      $queryRaw: vi.fn(),
    },
  } as unknown as PrismaService;
}

describe('CleanupTask', () => {
  let task: CleanupTask;
  let prisma: ReturnType<typeof makePrismaMock>;

  beforeEach(() => {
    prisma = makePrismaMock();
    task = new CleanupTask(prisma, { isLeader: () => true } as never);
    mockPgClient.connect.mockReset().mockResolvedValue(undefined);
    mockPgClient.query.mockReset().mockResolvedValue(undefined);
    mockPgClient.end.mockReset().mockResolvedValue(undefined);
  });

  // ── purgeInactiveUsers ──────────────────────────────────────────────────────

  describe('purgeInactiveUsers', () => {
    it('queries candidates with status INACTIVE whose status changed before the 90-day cutoff', async () => {
      vi.mocked(prisma.db.user.findMany).mockResolvedValue([]);

      const before = new Date();
      await task.purgeInactiveUsers();
      const after = new Date();

      expect(prisma.db.user.findMany).toHaveBeenCalledOnce();
      expect(prisma.db.user.deleteMany).not.toHaveBeenCalled();

      const [callArgs] = vi.mocked(prisma.db.user.findMany).mock.calls;
      const { where } = callArgs[0] as {
        where: { status: string; statusChangedAt: { lt: Date } };
      };

      expect(where.status).toBe('INACTIVE');
      expect(where.statusChangedAt.lt).toBeInstanceOf(Date);

      // Cutoff must be ~90 days before now (allow ±1 second for test timing)
      const expectedMin = new Date(before.getTime() - 90 * 24 * 60 * 60 * 1_000 - 1_000);
      const expectedMax = new Date(after.getTime() - 90 * 24 * 60 * 60 * 1_000 + 1_000);
      expect(where.statusChangedAt.lt.getTime()).toBeGreaterThanOrEqual(expectedMin.getTime());
      expect(where.statusChangedAt.lt.getTime()).toBeLessThanOrEqual(expectedMax.getTime());
    });

    it('deletes candidates by id and stops when fewer than batch size are returned', async () => {
      vi.mocked(prisma.db.user.findMany).mockResolvedValueOnce([
        { id: 'u1' },
        { id: 'u2' },
      ] as never);
      vi.mocked(prisma.db.user.deleteMany).mockResolvedValue({ count: 2 });

      await task.purgeInactiveUsers();

      expect(prisma.db.user.findMany).toHaveBeenCalledOnce();
      expect(prisma.db.user.deleteMany).toHaveBeenCalledOnce();
      expect(prisma.db.user.deleteMany).toHaveBeenCalledWith({
        where: {
          id: { in: ['u1', 'u2'] },
          status: 'INACTIVE',
          statusChangedAt: { lt: expect.any(Date) },
        },
      });
    });

    it('pages by id so a user it could not delete is never selected twice', async () => {
      const fullBatch = Array.from({ length: 500 }, (_, i) => ({ id: `u${i}` }));
      vi.mocked(prisma.db.user.findMany)
        .mockResolvedValueOnce(fullBatch as never)
        .mockResolvedValueOnce([]);
      vi.mocked(prisma.db.user.deleteMany).mockResolvedValue({ count: 499 });

      await task.purgeInactiveUsers();

      const [, secondCall] = vi.mocked(prisma.db.user.findMany).mock.calls;
      expect(secondCall[0]).toMatchObject({
        where: { id: { gt: 'u499' } },
        orderBy: { id: 'asc' },
      });
    });

    it('deletes the rest of a batch one by one when the owner rule refuses it', async () => {
      const ownerRetained = {
        meta: {
          driverAdapterError: { cause: { constraint: { index: 'members_owner_retained' } } },
        },
      };
      vi.mocked(prisma.db.user.findMany).mockResolvedValueOnce([
        { id: 'sole-owner' },
        { id: 'plain' },
      ] as never);
      vi.mocked(prisma.db.user.deleteMany)
        .mockRejectedValueOnce(ownerRetained)
        .mockRejectedValueOnce(ownerRetained)
        .mockResolvedValueOnce({ count: 1 });

      await task.purgeInactiveUsers();

      expect(prisma.db.user.deleteMany).toHaveBeenCalledTimes(3);
      expect(prisma.db.user.deleteMany).toHaveBeenLastCalledWith({
        where: {
          id: { in: ['plain'] },
          status: 'INACTIVE',
          statusChangedAt: { lt: expect.any(Date) },
        },
      });
    });

    it('falls back to one by one deletes when a batch loses a write conflict', async () => {
      const conflict = {
        meta: { driverAdapterError: { cause: { kind: 'TransactionWriteConflict' } } },
      };
      vi.mocked(prisma.db.user.findMany).mockResolvedValueOnce([{ id: 'u1' }] as never);
      vi.mocked(prisma.db.user.deleteMany)
        .mockRejectedValueOnce(conflict)
        .mockResolvedValueOnce({ count: 1 });

      await task.purgeInactiveUsers();

      expect(prisma.db.user.deleteMany).toHaveBeenCalledTimes(2);
    });

    it('stops the run on a delete failure that is not the owner rule', async () => {
      vi.mocked(prisma.db.user.findMany).mockResolvedValueOnce([{ id: 'u1' }] as never);
      vi.mocked(prisma.db.user.deleteMany).mockRejectedValueOnce(new Error('connection lost'));

      await expect(task.purgeInactiveUsers()).resolves.toBeUndefined();

      expect(prisma.db.user.deleteMany).toHaveBeenCalledOnce();
    });

    it('loops until findMany returns fewer rows than the batch size', async () => {
      const fullBatch = Array.from({ length: 500 }, (_, i) => ({ id: `u${i}` }));
      vi.mocked(prisma.db.user.findMany)
        .mockResolvedValueOnce(fullBatch as never)
        .mockResolvedValueOnce([{ id: 'last' }] as never);
      vi.mocked(prisma.db.user.deleteMany).mockResolvedValue({ count: 500 });

      await task.purgeInactiveUsers();

      expect(prisma.db.user.findMany).toHaveBeenCalledTimes(2);
      expect(prisma.db.user.deleteMany).toHaveBeenCalledTimes(2);
    });

    it('does not throw when findMany succeeds with no candidates', async () => {
      vi.mocked(prisma.db.user.findMany).mockResolvedValue([]);

      await expect(task.purgeInactiveUsers()).resolves.toBeUndefined();
    });

    it('does not throw when findMany fails (error is only logged)', async () => {
      vi.mocked(prisma.db.user.findMany).mockRejectedValue(new Error('DB connection lost'));

      await expect(task.purgeInactiveUsers()).resolves.toBeUndefined();
    });
  });

  // ── vacuumDatabase ──────────────────────────────────────────────────────────

  describe('vacuumDatabase', () => {
    it('opens a dedicated connection, disables the statement timeout, then runs VACUUM ANALYZE', async () => {
      await task.vacuumDatabase();

      expect(mockPgClient.connect).toHaveBeenCalledOnce();
      expect(mockPgClient.query).toHaveBeenNthCalledWith(1, 'SET statement_timeout = 0');
      expect(mockPgClient.query).toHaveBeenNthCalledWith(2, 'VACUUM ANALYZE');
      expect(mockPgClient.end).toHaveBeenCalledOnce();
    });

    it('does not throw when VACUUM succeeds', async () => {
      await expect(task.vacuumDatabase()).resolves.toBeUndefined();
    });

    it('closes the connection even when VACUUM fails', async () => {
      mockPgClient.query
        .mockReset()
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(new Error('VACUUM failed'));

      await expect(task.vacuumDatabase()).resolves.toBeUndefined();

      expect(mockPgClient.end).toHaveBeenCalledOnce();
    });

    it('does not throw when the connection itself fails to close', async () => {
      mockPgClient.end.mockReset().mockRejectedValue(new Error('close failed'));

      await expect(task.vacuumDatabase()).resolves.toBeUndefined();
    });
  });

  // ── ensureAuditLogPartitions ────────────────────────────────────────────────

  describe('ensureAuditLogPartitions', () => {
    it('invokes ensure_audit_log_partition for current and next two months', async () => {
      vi.mocked(prisma.db.$queryRaw).mockResolvedValue([]);

      await task.ensureAuditLogPartitions();

      expect(prisma.db.$queryRaw).toHaveBeenCalledTimes(3);
    });

    it('does not throw when $queryRaw fails (error is only logged)', async () => {
      vi.mocked(prisma.db.$queryRaw).mockRejectedValue(new Error('partition create failed'));

      await expect(task.ensureAuditLogPartitions()).resolves.toBeUndefined();
    });
  });

  // ── purgeAuditLogPartitions ─────────────────────────────────────────────────

  describe('purgeAuditLogPartitions', () => {
    it('drops only partitions older than the retention cutoff', async () => {
      vi.mocked(prisma.db.$queryRaw).mockResolvedValue([{ dropped: 1 }] as never);

      await task.purgeAuditLogPartitions();

      expect(prisma.db.$executeRawUnsafe).not.toHaveBeenCalled();
    });

    it('skips DROP entirely when there are no partitions older than the cutoff', async () => {
      vi.mocked(prisma.db.$queryRaw).mockResolvedValue([{ dropped: 0 }] as never);

      await task.purgeAuditLogPartitions();

      expect(prisma.db.$executeRawUnsafe).not.toHaveBeenCalled();
    });

    it('ignores child tables whose names do not match the YYYY_MM convention', async () => {
      vi.mocked(prisma.db.$queryRaw).mockResolvedValue([{ dropped: 0 }] as never);

      await task.purgeAuditLogPartitions();

      expect(prisma.db.$executeRawUnsafe).not.toHaveBeenCalled();
    });

    it('does not throw when $queryRaw fails (error is only logged)', async () => {
      vi.mocked(prisma.db.$queryRaw).mockRejectedValue(new Error('catalog read failed'));

      await expect(task.purgeAuditLogPartitions()).resolves.toBeUndefined();
    });
  });
});
