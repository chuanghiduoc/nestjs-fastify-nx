import { Injectable } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { VerificationRetentionService } from '@nestjs-fastify-nx/infra/auth';
import { LeaderJobRunner } from '../leadership/leader-job.runner';

@Injectable()
export class VerificationCleanupTask {
  constructor(
    private readonly jobs: LeaderJobRunner,
    private readonly verifications: VerificationRetentionService,
  ) {}

  // UTC-pinned to guard against host TZ drift; 03:45 keeps it clear of the other purge windows.
  @Cron('45 3 * * *', { name: 'verification-purge', timeZone: 'UTC' })
  async purgeExpiredVerifications(): Promise<void> {
    await this.jobs.run('Verification purge', () => this.verifications.purgeExpired());
  }
}
