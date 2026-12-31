import { Inject } from '@nestjs/common';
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
import type { OrganizationDeletionCanceledPayload } from '../../contract';

export class CancelOrganizationDeletionCommand extends Command<void> {
  constructor(
    readonly organizationId: string,
    readonly userId: string,
  ) {
    super();
  }
}

@CommandHandler(CancelOrganizationDeletionCommand)
export class CancelOrganizationDeletionHandler implements ICommandHandler<
  CancelOrganizationDeletionCommand,
  void
> {
  constructor(
    @Inject(ORGANIZATION_DELETION_REPOSITORY)
    private readonly deletions: OrganizationDeletionRepositoryPort,
    @Inject(TRANSACTION_PORT) private readonly database: TransactionPort,
    @Inject(EVENT_PUBLISHER_PORT) private readonly events: EventPublisherPort,
  ) {}

  async execute({ organizationId, userId }: CancelOrganizationDeletionCommand): Promise<void> {
    await this.database.transaction(async () => {
      const deleteAfter = await this.deletions.removeAndReturnScheduledTime(organizationId);
      if (!deleteAfter) return;

      const payload: OrganizationDeletionCanceledPayload = {
        actorId: userId,
        deleteAfter: deleteAfter.toISOString(),
      };
      await this.events.publish({
        eventId: generateId(),
        eventType: DOMAIN_EVENTS.ORGANIZATIONS_DELETION_CANCELED,
        aggregateId: organizationId,
        occurredAt: new Date(),
        organizationId,
        payload,
      });
    });
  }
}
