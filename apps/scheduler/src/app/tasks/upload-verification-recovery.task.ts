import { Injectable } from '@nestjs/common';
import { CommandBus } from '@nestjs/cqrs';
import { Cron, CronExpression } from '@nestjs/schedule';
import { RecoverUploadVerificationsCommand } from '@nestjs-fastify-nx/modules/upload';
import { LeaderJobRunner } from '../leadership/leader-job.runner';

@Injectable()
export class UploadVerificationRecoveryTask {
  constructor(
    private readonly jobs: LeaderJobRunner,
    private readonly commands: CommandBus,
  ) {}

  @Cron(CronExpression.EVERY_MINUTE, { timeZone: 'UTC' })
  async recover(): Promise<void> {
    await this.jobs.run('Upload verification recovery', () =>
      this.commands.execute(new RecoverUploadVerificationsCommand()),
    );
  }
}
