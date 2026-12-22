import { Injectable } from '@nestjs/common';
import { CommandBus } from '@nestjs/cqrs';
import { Cron } from '@nestjs/schedule';
import { PurgeExpiredSessionsCommand } from '@nestjs-fastify-nx/modules/sessions';
import { LeaderJobRunner } from '../leadership/leader-job.runner';

@Injectable()
export class SessionCleanupTask {
  constructor(
    private readonly jobs: LeaderJobRunner,
    private readonly commands: CommandBus,
  ) {}

  // UTC-pinned to guard against host TZ drift; 03:30 sits between the outbox purge (03:15) and
  // verification purge (03:45).
  @Cron('30 3 * * *', { name: 'session-purge', timeZone: 'UTC' })
  async purgeExpiredSessions(): Promise<void> {
    await this.jobs.run('Session purge', () =>
      this.commands.execute(new PurgeExpiredSessionsCommand()),
    );
  }
}
