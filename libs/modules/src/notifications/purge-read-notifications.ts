import { Inject, Logger } from '@nestjs/common';
import { Command, CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { positiveIntEnv, runBatchedPurge } from '@nestjs-fastify-nx/shared';
import {
  NOTIFICATION_REPOSITORY,
  type NotificationRepositoryPort,
} from './notification-repository.port';

export class PurgeReadNotificationsCommand extends Command<number> {}

@CommandHandler(PurgeReadNotificationsCommand)
export class PurgeReadNotificationsHandler implements ICommandHandler<
  PurgeReadNotificationsCommand,
  number
> {
  private readonly logger = new Logger(PurgeReadNotificationsHandler.name);

  constructor(
    @Inject(NOTIFICATION_REPOSITORY) private readonly notifications: NotificationRepositoryPort,
  ) {}

  execute(): Promise<number> {
    const retentionDays = positiveIntEnv('NOTIFICATION_PURGE_RETENTION_DAYS', 90);
    return runBatchedPurge({
      label: 'Notification purge',
      logger: this.logger,
      batchSize: positiveIntEnv('NOTIFICATION_PURGE_BATCH_SIZE', 1_000),
      maxBatches: positiveIntEnv('NOTIFICATION_PURGE_MAX_BATCHES', 100),
      purgeBatch: (batchSize) => this.notifications.deleteReadOlderThan(retentionDays, batchSize),
    });
  }
}
