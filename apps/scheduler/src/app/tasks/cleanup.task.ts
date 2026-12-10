import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { Client as PgClient } from 'pg';
import { PrismaService, isOwnerRetainedViolation } from '@nestjs-fastify-nx/infra/database';
import { injectDatabasePassword, positiveIntEnv } from '@nestjs-fastify-nx/shared';
import { UserStatus } from '@nestjs-fastify-nx/modules/users';
import { SchedulerLeaderService } from '../leadership/scheduler-leader.service';

type WriteConflict = { meta?: { driverAdapterError?: { cause?: { kind?: string } } } };

function isSkippable(error: unknown): boolean {
  const conflict = error as WriteConflict | null;
  return (
    isOwnerRetainedViolation(error) ||
    conflict?.meta?.driverAdapterError?.cause?.kind === 'TransactionWriteConflict'
  );
}

@Injectable()
export class CleanupTask {
  private readonly logger = new Logger(CleanupTask.name);
  private readonly auditRetentionMonths = positiveIntEnv('AUDIT_LOG_RETENTION_MONTHS', 12);
  private readonly inactiveUserRetentionDays = positiveIntEnv('INACTIVE_USER_RETENTION_DAYS', 90);
  private readonly userPurgeBatchSize = positiveIntEnv('USER_PURGE_BATCH_SIZE', 500);
  private readonly userPurgeMaxBatches = positiveIntEnv('USER_PURGE_MAX_BATCHES', 200);
  // @nestjs/schedule does not serialize overlapping ticks; one flag per cron method skips a tick whose
  // predecessor is still running without blocking the other (independent) crons on this class.
  private purgeUsersRunning = false;
  private vacuumRunning = false;
  private ensurePartitionsRunning = false;
  private purgePartitionsRunning = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly leadership: SchedulerLeaderService,
  ) {}

  @Cron(CronExpression.EVERY_DAY_AT_2AM, { timeZone: 'UTC' })
  async purgeInactiveUsers(): Promise<void> {
    if (!this.leadership.isLeader() || this.purgeUsersRunning) return;
    this.purgeUsersRunning = true;
    this.logger.log(
      `Starting inactive-user purge (>${this.inactiveUserRetentionDays} days INACTIVE)`,
    );

    const cutoff = new Date(Date.now() - this.inactiveUserRetentionDays * 86_400_000);

    let totalPurged = 0;
    let totalRetained = 0;
    let lastSeenId: string | undefined;
    try {
      for (let batch = 0; batch < this.userPurgeMaxBatches; batch++) {
        const candidates = await this.prisma.db.user.findMany({
          where: {
            status: UserStatus.INACTIVE,
            statusChangedAt: { lt: cutoff },
            ...(lastSeenId ? { id: { gt: lastSeenId } } : {}),
          },
          select: { id: true },
          orderBy: { id: 'asc' },
          take: this.userPurgeBatchSize,
        });

        if (candidates.length === 0) break;

        const ids = candidates.map((u) => u.id);
        lastSeenId = ids[ids.length - 1];
        const purgedBefore = totalPurged;
        await this.purgeUsers(ids, cutoff, (count) => {
          totalPurged += count;
        });
        totalRetained += ids.length - (totalPurged - purgedBefore);

        if (candidates.length < this.userPurgeBatchSize) break;
      }

      this.logger.log(
        `Purged ${totalPurged} inactive user(s) whose status changed before ${cutoff.toISOString()}`,
      );
      if (totalRetained > 0) {
        this.logger.warn(
          { totalRetained },
          'Kept inactive user(s) that changed status meanwhile or are the only owner of an organization with other members',
        );
      }
    } catch (error) {
      this.logger.error({ err: error, totalPurged }, 'Inactive-user purge failed');
    } finally {
      this.purgeUsersRunning = false;
    }
  }

  private async purgeUsers(
    ids: readonly string[],
    cutoff: Date,
    onPurged: (count: number) => void,
  ): Promise<void> {
    try {
      onPurged(await this.deleteInactiveUsers(ids, cutoff));
      return;
    } catch (error) {
      if (!isSkippable(error)) throw error;
    }

    for (const id of ids) {
      try {
        onPurged(await this.deleteInactiveUsers([id], cutoff));
      } catch (error) {
        if (!isSkippable(error)) throw error;
      }
    }
  }

  private async deleteInactiveUsers(ids: readonly string[], cutoff: Date): Promise<number> {
    const { count } = await this.prisma.db.user.deleteMany({
      where: {
        id: { in: [...ids] },
        status: UserStatus.INACTIVE,
        statusChangedAt: { lt: cutoff },
      },
    });
    return count;
  }

  @Cron('0 3 * * 0', { timeZone: 'UTC' }) // Sunday 03:00 UTC
  async vacuumDatabase(): Promise<void> {
    if (!this.leadership.isLeader() || this.vacuumRunning) return;
    this.vacuumRunning = true;
    this.logger.log('Running VACUUM ANALYZE');

    // Dedicated connection: the pooled client carries DATABASE_STATEMENT_TIMEOUT_MS (30s) and can't
    // guarantee `SET statement_timeout` + VACUUM land on the same backend (VACUUM also can't run in
    // a transaction, ruling out SET LOCAL). DATABASE_DIRECT_URL bypasses a pgbouncer transaction-mode
    // pooler that would otherwise split the two statements across backends; it falls back to
    // DATABASE_URL when no pooler is deployed.
    // Construct inside the try so a Client/DSN construction throw still resets `vacuumRunning` in the
    // finally — otherwise a stuck flag would permanently skip every future run.
    let client: PgClient | undefined;
    try {
      client = new PgClient({
        connectionString: injectDatabasePassword(
          process.env['DATABASE_DIRECT_URL'] ?? process.env['DATABASE_URL'],
          process.env['DB_PASSWORD_FILE'],
        ),
      });
      await client.connect();
      await client.query('SET statement_timeout = 0');
      await client.query('VACUUM ANALYZE');
      this.logger.log('VACUUM ANALYZE complete');
    } catch (error) {
      this.logger.error({ err: error }, 'VACUUM ANALYZE failed');
    } finally {
      if (client) {
        try {
          await client.end();
        } catch (closeError) {
          this.logger.error({ err: closeError }, 'Failed to close VACUUM connection');
        }
      }
      this.vacuumRunning = false;
    }
  }

  @Cron(CronExpression.EVERY_DAY_AT_4AM, { timeZone: 'UTC' })
  async ensureAuditLogPartitions(): Promise<void> {
    if (!this.leadership.isLeader() || this.ensurePartitionsRunning) return;
    this.ensurePartitionsRunning = true;
    try {
      for (const offset of [0, 1, 2]) {
        await this.prisma.db
          .$executeRaw`SELECT ensure_audit_log_partition(NOW() + (${offset} || ' months')::interval)`;
      }
      this.logger.log('Ensured audit_logs partitions for current + next 2 months');
    } catch (error) {
      this.logger.error({ err: error }, 'Audit partition ensure failed');
    } finally {
      this.ensurePartitionsRunning = false;
    }
  }

  @Cron('30 4 1 * *', { timeZone: 'UTC' }) // 1st of month 04:30 UTC — after partition ensure at 04:00; DROP is O(1) vs streaming DELETE
  async purgeAuditLogPartitions(): Promise<void> {
    if (!this.leadership.isLeader() || this.purgePartitionsRunning) return;
    this.purgePartitionsRunning = true;
    const cutoff = new Date();
    cutoff.setUTCDate(1);
    cutoff.setUTCHours(0, 0, 0, 0);
    // Retention includes the active month: 1 keeps only current, 12 keeps current + 11 prior.
    cutoff.setUTCMonth(cutoff.getUTCMonth() - (this.auditRetentionMonths - 1));

    const cutoffYear = cutoff.getUTCFullYear();
    const cutoffMonth = cutoff.getUTCMonth() + 1;
    const cutoffDate = `${cutoffYear}-${String(cutoffMonth).padStart(2, '0')}-01`;

    let dropped = 0;
    try {
      const result = await this.prisma.db.$queryRaw<{ dropped: number }[]>`
        SELECT drop_expired_audit_log_partitions(${cutoffDate}::date) AS dropped`;
      dropped = Number(result[0]?.dropped ?? 0);

      this.logger.log(
        `Purged ${dropped} audit_logs partition(s) older than ${cutoffYear}-${String(cutoffMonth).padStart(2, '0')}`,
      );
    } catch (error) {
      this.logger.error({ err: error, dropped }, 'Audit partition purge failed');
    } finally {
      this.purgePartitionsRunning = false;
    }
  }
}
