import { Injectable } from '@nestjs/common';
import { CommandBus } from '@nestjs/cqrs';
import { Cron } from '@nestjs/schedule';
import { PurgeReadNotificationsCommand } from '@nestjs-fastify-nx/modules/notifications';
import { LeaderJobRunner } from '../leadership/leader-job.runner';

@Injectable()
export class NotificationCleanupTask {
  constructor(
    private readonly jobs: LeaderJobRunner,
    private readonly commands: CommandBus,
  ) {}

  @Cron('55 3 * * *', { name: 'notification-purge', timeZone: 'UTC' })
  async purgeReadNotifications(): Promise<void> {
    await this.jobs.run('Notification purge', () =>
      this.commands.execute(new PurgeReadNotificationsCommand()),
    );
  }
}
