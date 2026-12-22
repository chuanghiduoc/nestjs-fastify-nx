import { Injectable } from '@nestjs/common';
import { CommandBus } from '@nestjs/cqrs';
import { Cron, CronExpression } from '@nestjs/schedule';
import { DatabaseVacuumService } from '@nestjs-fastify-nx/infra/database';
import {
  EnsureAuditLogPartitionsCommand,
  PurgeAuditLogPartitionsCommand,
} from '@nestjs-fastify-nx/modules/audit-log';
import { PurgeInactiveUsersCommand } from '@nestjs-fastify-nx/modules/users';
import { LeaderJobRunner } from '../leadership/leader-job.runner';

@Injectable()
export class CleanupTask {
  constructor(
    private readonly jobs: LeaderJobRunner,
    private readonly commands: CommandBus,
    private readonly database: DatabaseVacuumService,
  ) {}

  @Cron(CronExpression.EVERY_DAY_AT_2AM, { timeZone: 'UTC' })
  async purgeInactiveUsers(): Promise<void> {
    await this.jobs.run('Inactive-user purge', () =>
      this.commands.execute(new PurgeInactiveUsersCommand()),
    );
  }

  @Cron('0 3 * * 0', { timeZone: 'UTC' }) // Sunday 03:00 UTC
  async vacuumDatabase(): Promise<void> {
    await this.jobs.run('VACUUM ANALYZE', () => this.database.vacuum());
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
}
