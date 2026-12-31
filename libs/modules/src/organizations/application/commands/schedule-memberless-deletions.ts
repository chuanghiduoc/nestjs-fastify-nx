import { Inject, Logger } from '@nestjs/common';
import { Command, CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import {
  EVENT_PUBLISHER_PORT,
  type EventPublisherPort,
  TRANSACTION_PORT,
  type TransactionPort,
} from '@nestjs-fastify-nx/core';
import { DOMAIN_EVENTS, generateId } from '@nestjs-fastify-nx/shared';
import {
  ORGANIZATION_DELETION_REPOSITORY,
  type OrganizationDeletionRepositoryPort,
} from '../../domain/ports/organization-deletion-repository.port';
import type { OrganizationDeletionScheduledPayload } from '../../contract';
import { deleteAfterGracePeriod } from '../organization-deletion-grace';
import { organizationPurgeBatches } from '../organization-purge-batches';

const MIN_ORGANIZATION_AGE_DAYS = 1;

export class ScheduleMemberlessDeletionsCommand extends Command<number> {}

@CommandHandler(ScheduleMemberlessDeletionsCommand)
export class ScheduleMemberlessDeletionsHandler implements ICommandHandler<
  ScheduleMemberlessDeletionsCommand,
  number
> {
  private readonly logger = new Logger(ScheduleMemberlessDeletionsHandler.name);

  constructor(
    @Inject(ORGANIZATION_DELETION_REPOSITORY)
    private readonly deletions: OrganizationDeletionRepositoryPort,
    @Inject(TRANSACTION_PORT) private readonly database: TransactionPort,
    @Inject(EVENT_PUBLISHER_PORT) private readonly events: EventPublisherPort,
  ) {}

  async execute(): Promise<number> {
    const { batchSize, maxBatches } = organizationPurgeBatches();
    const deleteAfter = deleteAfterGracePeriod(new Date());
    let scheduled = 0;
    let lastScheduled = batchSize;
    for (let batch = 0; batch < maxBatches && lastScheduled >= batchSize; batch++) {
      lastScheduled = await this.scheduleBatch(batchSize, deleteAfter);
      scheduled += lastScheduled;
    }

    this.logger.log({ scheduled }, 'Memberless-organization deletion schedule finished');
    if (lastScheduled >= batchSize) {
      this.logger.warn(
        { scheduled, maxBatches },
        'Memberless-organization deletion schedule reached its limit',
      );
    }
    return scheduled;
  }

  private scheduleBatch(limit: number, deleteAfter: Date): Promise<number> {
    const payload: OrganizationDeletionScheduledPayload = {
      deleteAfter: deleteAfter.toISOString(),
    };
    return this.database.transaction(async () => {
      const organizationIds = await this.deletions.scheduleMemberless({
        minAgeDays: MIN_ORGANIZATION_AGE_DAYS,
        limit,
        deleteAfter,
      });
      await this.events.publishAll(
        organizationIds.map((organizationId) => ({
          eventId: generateId(),
          eventType: DOMAIN_EVENTS.ORGANIZATIONS_DELETION_SCHEDULED,
          aggregateId: organizationId,
          occurredAt: new Date(),
          organizationId,
          payload,
        })),
      );
      return organizationIds.length;
    });
  }
}
