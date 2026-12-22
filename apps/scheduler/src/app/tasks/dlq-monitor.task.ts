import { Injectable } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { DeadLetterMonitorService } from '@nestjs-fastify-nx/infra/redis';
import { LeaderJobRunner } from '../leadership/leader-job.runner';

@Injectable()
export class DlqMonitorTask {
  constructor(
    private readonly jobs: LeaderJobRunner,
    private readonly deadLetters: DeadLetterMonitorService,
  ) {}

  @Cron(CronExpression.EVERY_MINUTE, { timeZone: 'UTC' })
  async check(): Promise<void> {
    await this.jobs.run('DLQ check', () => this.deadLetters.check());
  }

  @Cron(CronExpression.EVERY_5_MINUTES, { timeZone: 'UTC' })
  async reconcile(): Promise<void> {
    await this.jobs.run('DLQ reconcile', () => this.deadLetters.reconcile());
  }
}
