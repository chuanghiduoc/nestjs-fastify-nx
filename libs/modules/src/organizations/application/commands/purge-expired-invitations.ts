import { Inject, Logger } from '@nestjs/common';
import { Command, CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { positiveIntEnv, runBatchedPurge } from '@nestjs-fastify-nx/shared';
import {
  INVITATION_REPOSITORY,
  type InvitationRepositoryPort,
} from '../../domain/ports/invitation-repository.port';

export class PurgeExpiredInvitationsCommand extends Command<number> {}

@CommandHandler(PurgeExpiredInvitationsCommand)
export class PurgeExpiredInvitationsHandler implements ICommandHandler<
  PurgeExpiredInvitationsCommand,
  number
> {
  private readonly logger = new Logger(PurgeExpiredInvitationsHandler.name);

  constructor(
    @Inject(INVITATION_REPOSITORY) private readonly invitations: InvitationRepositoryPort,
  ) {}

  execute(): Promise<number> {
    const retentionDays = positiveIntEnv('INVITATION_PURGE_RETENTION_DAYS', 30);
    return runBatchedPurge({
      label: 'Invitation purge',
      logger: this.logger,
      batchSize: positiveIntEnv('INVITATION_PURGE_BATCH_SIZE', 500),
      maxBatches: positiveIntEnv('INVITATION_PURGE_MAX_BATCHES', 100),
      purgeBatch: (batchSize) => this.invitations.deleteExpired(retentionDays, batchSize),
    });
  }
}
