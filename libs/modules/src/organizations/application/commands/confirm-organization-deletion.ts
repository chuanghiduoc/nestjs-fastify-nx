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
import { hashDeletionToken } from '../../domain/organization-deletion-token';
import type { OrganizationDeletionScheduledPayload } from '../../contract';
import type { OrganizationDeletionDto } from '../dto/organization-deletion-application.dto';
import { deleteAfterGracePeriod } from '../organization-deletion-grace';
import { deletionTokenInvalid } from '../organization-errors';

export class ConfirmOrganizationDeletionCommand extends Command<OrganizationDeletionDto> {
  constructor(
    readonly organizationId: string,
    readonly userId: string,
    readonly token: string,
  ) {
    super();
  }
}

@CommandHandler(ConfirmOrganizationDeletionCommand)
export class ConfirmOrganizationDeletionHandler implements ICommandHandler<
  ConfirmOrganizationDeletionCommand,
  OrganizationDeletionDto
> {
  constructor(
    @Inject(ORGANIZATION_DELETION_REPOSITORY)
    private readonly deletions: OrganizationDeletionRepositoryPort,
    @Inject(TRANSACTION_PORT) private readonly database: TransactionPort,
    @Inject(EVENT_PUBLISHER_PORT) private readonly events: EventPublisherPort,
  ) {}

  async execute({
    organizationId,
    userId,
    token,
  }: ConfirmOrganizationDeletionCommand): Promise<OrganizationDeletionDto> {
    const confirmedAt = new Date();
    const deleteAfter = deleteAfterGracePeriod(confirmedAt);
    const payload: OrganizationDeletionScheduledPayload = {
      actorId: userId,
      deleteAfter: deleteAfter.toISOString(),
    };

    await this.database.transaction(async () => {
      const confirmed = await this.deletions.confirm({
        organizationId,
        requesterId: userId,
        tokenHash: hashDeletionToken(token),
        confirmedAt,
        deleteAfter,
      });
      if (!confirmed) throw deletionTokenInvalid();

      await this.events.publish({
        eventId: generateId(),
        eventType: DOMAIN_EVENTS.ORGANIZATIONS_DELETION_SCHEDULED,
        aggregateId: organizationId,
        occurredAt: confirmedAt,
        organizationId,
        payload,
      });
    });

    return { deleteAfter };
  }
}
