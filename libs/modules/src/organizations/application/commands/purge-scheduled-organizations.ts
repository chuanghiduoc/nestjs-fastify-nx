import { Inject, Logger } from '@nestjs/common';
import { Command, CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import {
  ORGANIZATION_DELETION_REPOSITORY,
  type DueDeletion,
  type OrganizationDeletionRepositoryPort,
} from '../../domain/ports/organization-deletion-repository.port';
import { organizationPurgeBatches } from '../organization-purge-batches';

export class PurgeScheduledOrganizationsCommand extends Command<number> {}

@CommandHandler(PurgeScheduledOrganizationsCommand)
export class PurgeScheduledOrganizationsHandler implements ICommandHandler<
  PurgeScheduledOrganizationsCommand,
  number
> {
  private readonly logger = new Logger(PurgeScheduledOrganizationsHandler.name);

  constructor(
    @Inject(ORGANIZATION_DELETION_REPOSITORY)
    private readonly deletions: OrganizationDeletionRepositoryPort,
  ) {}

  async execute(): Promise<number> {
    const { batchSize, maxBatches } = organizationPurgeBatches();
    const failures: unknown[] = [];
    let purged = 0;
    let due: DueDeletion[] = [];
    for (let batch = 0; batch < maxBatches; batch++) {
      due = await this.deletions.findDue(batchSize, due.at(-1));
      purged += await this.deleteEach(due, failures);
      if (due.length < batchSize) break;
    }

    this.logger.log({ purged, failed: failures.length }, 'Scheduled-organization purge finished');
    if (due.length >= batchSize) {
      this.logger.warn({ purged, maxBatches }, 'Scheduled-organization purge reached its limit');
    }
    if (failures.length > 0) throw failures[0];
    return purged;
  }

  private async deleteEach(due: readonly DueDeletion[], failures: unknown[]): Promise<number> {
    let deleted = 0;
    for (const { organizationId } of due) {
      try {
        if (await this.deletions.deleteOrganizationIfDue(organizationId)) deleted += 1;
      } catch (err) {
        failures.push(err);
        this.logger.error({ err, organizationId }, 'Scheduled deletion of an organization failed');
      }
    }
    return deleted;
  }
}
