import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import {
  LocalStorageAdapter,
  STORAGE_PORT,
  type StoragePort,
} from '@nestjs-fastify-nx/infra/storage';
import { LeaderJobRunner } from '../leadership/leader-job.runner';
import type { SchedulerEnvConfig } from '../../config/env.validation';

const STAGING_PREFIX = 'uploads';
const MS_PER_DAY = 86_400_000;

@Injectable()
export class LocalStagingExpiryTask {
  private readonly logger = new Logger(LocalStagingExpiryTask.name);
  private readonly local: LocalStorageAdapter | null;
  private readonly expiryDays: number;

  constructor(
    @Inject(STORAGE_PORT) storage: StoragePort,
    config: ConfigService<SchedulerEnvConfig, true>,
    private readonly jobs: LeaderJobRunner,
  ) {
    this.local = storage instanceof LocalStorageAdapter ? storage : null;
    this.expiryDays = config.get('STORAGE_ORPHAN_EXPIRY_DAYS', { infer: true });
  }

  @Cron(CronExpression.EVERY_HOUR, { name: 'local-staging-expiry', timeZone: 'UTC' })
  async expire(): Promise<void> {
    const local = this.local;
    if (!local) return;
    await this.jobs.run('Local staging expiry', () => this.expireStaging(local));
  }

  private async expireStaging(local: LocalStorageAdapter): Promise<void> {
    const cutoff = new Date(Date.now() - this.expiryDays * MS_PER_DAY);
    const deleted = await local.deleteObjectsOlderThan(STAGING_PREFIX, cutoff);
    if (deleted > 0) this.logger.log(`Expired ${deleted} unconfirmed local staging object(s)`);
  }
}
