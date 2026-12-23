import { Inject, Logger } from '@nestjs/common';
import { Command, CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { runBatchedPurge } from '@nestjs-fastify-nx/shared';
import {
  ORGANIZATION_REPOSITORY,
  type OrganizationRepositoryPort,
} from '../../domain/ports/organization-repository.port';

const MIN_ORGANIZATION_AGE_DAYS = 1;
const BATCH_SIZE = 100;
const MAX_BATCHES = 100;

export class PurgeMemberlessOrganizationsCommand extends Command<number> {}

@CommandHandler(PurgeMemberlessOrganizationsCommand)
export class PurgeMemberlessOrganizationsHandler implements ICommandHandler<
  PurgeMemberlessOrganizationsCommand,
  number
> {
  private readonly logger = new Logger(PurgeMemberlessOrganizationsHandler.name);

  constructor(
    @Inject(ORGANIZATION_REPOSITORY) private readonly organizations: OrganizationRepositoryPort,
  ) {}

  execute(): Promise<number> {
    return runBatchedPurge({
      label: 'Memberless-organization purge',
      logger: this.logger,
      batchSize: BATCH_SIZE,
      maxBatches: MAX_BATCHES,
      purgeBatch: (batchSize) =>
        this.organizations.deleteMemberless(MIN_ORGANIZATION_AGE_DAYS, batchSize),
    });
  }
}
