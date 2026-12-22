import { Injectable } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { OutboxRetentionService } from '@nestjs-fastify-nx/infra/messaging';
import { LeaderJobRunner } from '../leadership/leader-job.runner';

@Injectable()
export class OutboxCleanupTask {
  constructor(
    private readonly jobs: LeaderJobRunner,
    private readonly outbox: OutboxRetentionService,
  ) {}

  // UTC-pinned to guard against host TZ drift; 03:15 runs after weekly VACUUM at 03:00 Sun.
  @Cron('15 3 * * *', { name: 'outbox-purge', timeZone: 'UTC' })
  async purgeOldOutboxEvents(): Promise<void> {
    await this.jobs.run('Outbox purge', () => this.outbox.purgeProcessed());
  }

  @Cron('50 3 * * *', { name: 'outbox-parked-purge', timeZone: 'UTC' })
  async purgeParkedOutboxEvents(): Promise<void> {
    await this.jobs.run('Parked outbox purge', () => this.outbox.purgeParked());
  }
}
