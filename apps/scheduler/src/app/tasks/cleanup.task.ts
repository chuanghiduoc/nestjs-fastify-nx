import { Injectable, Logger } from '@nestjs/common';
import { CommandBus } from '@nestjs/cqrs';
import { Cron, CronExpression } from '@nestjs/schedule';
import { Client as PgClient } from 'pg';
import {
  EnsureAuditLogPartitionsCommand,
  PurgeAuditLogPartitionsCommand,
} from '@nestjs-fastify-nx/modules/audit-log';
import { PurgeInactiveUsersCommand } from '@nestjs-fastify-nx/modules/users';
import { injectDatabasePassword } from '@nestjs-fastify-nx/shared';
import { LeaderJobRunner } from '../leadership/leader-job.runner';

@Injectable()
export class CleanupTask {
  private readonly logger = new Logger(CleanupTask.name);

  constructor(
    private readonly jobs: LeaderJobRunner,
    private readonly commands: CommandBus,
  ) {}

  @Cron(CronExpression.EVERY_DAY_AT_2AM, { timeZone: 'UTC' })
  async purgeInactiveUsers(): Promise<void> {
    await this.jobs.run('Inactive-user purge', () =>
      this.commands.execute(new PurgeInactiveUsersCommand()),
    );
  }

  @Cron('0 3 * * 0', { timeZone: 'UTC' }) // Sunday 03:00 UTC
  async vacuumDatabase(): Promise<void> {
    await this.jobs.run('VACUUM ANALYZE', () => this.vacuum());
  }

  @Cron(CronExpression.EVERY_DAY_AT_4AM, { timeZone: 'UTC' })
  async ensureAuditLogPartitions(): Promise<void> {
    await this.jobs.run('Audit partition ensure', () =>
      this.commands.execute(new EnsureAuditLogPartitionsCommand()),
    );
  }

  @Cron('30 4 1 * *', { timeZone: 'UTC' }) // 1st of month 04:30 UTC — after partition ensure at 04:00; DROP is O(1) vs streaming DELETE
  async purgeAuditLogPartitions(): Promise<void> {
    await this.jobs.run('Audit partition purge', () =>
      this.commands.execute(new PurgeAuditLogPartitionsCommand()),
    );
  }

  // Dedicated connection: the pooled client carries DATABASE_STATEMENT_TIMEOUT_MS (30s) and can't
  // guarantee `SET statement_timeout` + VACUUM land on the same backend (VACUUM also can't run in
  // a transaction, ruling out SET LOCAL). DATABASE_DIRECT_URL bypasses a pgbouncer transaction-mode
  // pooler that would otherwise split the two statements across backends; it falls back to
  // DATABASE_URL when no pooler is deployed.
  private async vacuum(): Promise<void> {
    this.logger.log('Running VACUUM ANALYZE');
    const client = new PgClient({
      connectionString: injectDatabasePassword(
        process.env['DATABASE_DIRECT_URL'] || process.env['DATABASE_URL'],
        process.env['DB_PASSWORD_FILE'],
      ),
    });
    try {
      await client.connect();
      await client.query('SET statement_timeout = 0');
      await client.query('VACUUM ANALYZE');
      this.logger.log('VACUUM ANALYZE complete');
    } finally {
      await client.end().catch((err: unknown) => {
        this.logger.error({ err }, 'Failed to close VACUUM connection');
      });
    }
  }
}
