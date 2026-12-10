import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { PrismaService } from '@nestjs-fastify-nx/infra/database';
import type { SchedulerLeaderService } from '../leadership/scheduler-leader.service';
import { BatchedPurgeRunner } from './batched-purge.runner';
import { InvitationCleanupTask } from './invitation-cleanup.task';
import { NotificationCleanupTask } from './notification-cleanup.task';
import { SessionCleanupTask } from './session-cleanup.task';
import { VerificationCleanupTask } from './verification-cleanup.task';

type PurgeTask = (
  leadership: SchedulerLeaderService,
  runner: BatchedPurgeRunner,
) => () => Promise<void>;

interface PurgeCase {
  name: string;
  build: PurgeTask;
  table: string;
  where: RegExp[];
  cutoffDays: number;
}

const AGE_FILTER = (column: string) =>
  new RegExp(`"${column}" < NOW\\(\\) - \\(\\$1 \\|\\| ' days'\\)::interval`);

const CASES: PurgeCase[] = [
  {
    name: 'SessionCleanupTask',
    build: (leadership, runner) => {
      const task = new SessionCleanupTask(leadership, runner);
      return () => task.purgeExpiredSessions();
    },
    table: 'sessions',
    where: [AGE_FILTER('expiresAt')],
    cutoffDays: 1,
  },
  {
    name: 'VerificationCleanupTask',
    build: (leadership, runner) => {
      const task = new VerificationCleanupTask(leadership, runner);
      return () => task.purgeExpiredVerifications();
    },
    table: 'verifications',
    where: [AGE_FILTER('expiresAt')],
    cutoffDays: 1,
  },
  {
    name: 'InvitationCleanupTask',
    build: (leadership, runner) => {
      const task = new InvitationCleanupTask(leadership, runner);
      return () => task.purgeExpiredInvitations();
    },
    table: 'invitations',
    where: [AGE_FILTER('expiresAt')],
    cutoffDays: 30,
  },
  {
    name: 'NotificationCleanupTask',
    build: (leadership, runner) => {
      const task = new NotificationCleanupTask(leadership, runner);
      return () => task.purgeReadNotifications();
    },
    table: 'notifications',
    where: [AGE_FILTER('createdAt'), /"readAt" IS NOT NULL/],
    cutoffDays: 90,
  },
];

function leader(isLeader: boolean): SchedulerLeaderService {
  return { isLeader: () => isLeader } as unknown as SchedulerLeaderService;
}

describe.each(CASES)('$name', ({ build, table, where, cutoffDays }) => {
  let executeRawUnsafe: ReturnType<typeof vi.fn>;
  let runner: BatchedPurgeRunner;

  beforeEach(() => {
    executeRawUnsafe = vi.fn().mockResolvedValue(0);
    runner = new BatchedPurgeRunner({
      db: { $executeRawUnsafe: executeRawUnsafe },
    } as unknown as PrismaService);
  });

  it(`purges the ${table} table past its retention window`, async () => {
    await build(leader(true), runner)();

    const [sql, cutoff] = executeRawUnsafe.mock.calls[0] as [string, string];
    expect(sql).toContain(`DELETE FROM "${table}"`);
    expect(where.filter((pattern) => !pattern.test(sql))).toEqual([]);
    expect(Number(cutoff)).toBe(cutoffDays);
  });

  it('never touches the database as a follower', async () => {
    await build(leader(false), runner)();

    expect(executeRawUnsafe).not.toHaveBeenCalled();
  });
});
