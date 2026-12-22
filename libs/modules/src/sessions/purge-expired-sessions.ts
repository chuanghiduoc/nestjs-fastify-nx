import { Inject, Logger } from '@nestjs/common';
import { Command, CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { positiveIntEnv, runBatchedPurge } from '@nestjs-fastify-nx/shared';
import { SESSION_REPOSITORY, type SessionRepositoryPort } from './session-repository.port';

export class PurgeExpiredSessionsCommand extends Command<number> {}

@CommandHandler(PurgeExpiredSessionsCommand)
export class PurgeExpiredSessionsHandler implements ICommandHandler<
  PurgeExpiredSessionsCommand,
  number
> {
  private readonly logger = new Logger(PurgeExpiredSessionsHandler.name);

  constructor(@Inject(SESSION_REPOSITORY) private readonly sessions: SessionRepositoryPort) {}

  execute(): Promise<number> {
    const graceDays = positiveIntEnv('SESSION_PURGE_GRACE_DAYS', 1);
    return runBatchedPurge({
      label: 'Session purge',
      logger: this.logger,
      batchSize: positiveIntEnv('SESSION_PURGE_BATCH_SIZE', 1_000),
      maxBatches: positiveIntEnv('SESSION_PURGE_MAX_BATCHES', 200),
      purgeBatch: (batchSize) => this.sessions.deleteExpired(graceDays, batchSize),
    });
  }
}
