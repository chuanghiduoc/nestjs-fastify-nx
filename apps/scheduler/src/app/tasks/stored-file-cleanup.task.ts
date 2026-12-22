import { Injectable } from '@nestjs/common';
import { CommandBus } from '@nestjs/cqrs';
import { Cron, CronExpression } from '@nestjs/schedule';
import {
  ExpireStagedUploadsCommand,
  PurgeDeletedUploadsCommand,
  ReclaimOrphanedUploadsCommand,
  ReclaimStaleUploadsCommand,
} from '@nestjs-fastify-nx/modules/upload';
import { LeaderJobRunner } from '../leadership/leader-job.runner';

@Injectable()
export class StoredFileCleanupTask {
  constructor(
    private readonly jobs: LeaderJobRunner,
    private readonly commands: CommandBus,
  ) {}

  @Cron(CronExpression.EVERY_HOUR, { timeZone: 'UTC' })
  async cleanup(): Promise<void> {
    await this.jobs.run('Stored-file cleanup', () =>
      this.commands.execute(new ReclaimStaleUploadsCommand()),
    );
  }

  @Cron(CronExpression.EVERY_HOUR, { name: 'staged-upload-expiry', timeZone: 'UTC' })
  async expireStaged(): Promise<void> {
    await this.jobs.run('Staged upload expiry', () =>
      this.commands.execute(new ExpireStagedUploadsCommand()),
    );
  }

  @Cron('50 3 * * *', { name: 'stored-file-orphan-purge', timeZone: 'UTC' })
  async cleanupOrphaned(): Promise<void> {
    await this.jobs.run('Stored-file orphan purge', () =>
      this.commands.execute(new ReclaimOrphanedUploadsCommand()),
    );
  }

  @Cron('20 4 * * *', { name: 'stored-file-retention-purge', timeZone: 'UTC' })
  async purgeSoftDeleted(): Promise<void> {
    await this.jobs.run('Stored-file retention purge', () =>
      this.commands.execute(new PurgeDeletedUploadsCommand()),
    );
  }
}
