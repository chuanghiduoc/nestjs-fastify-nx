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
  FEATURE_FLAG_REPOSITORY,
  type FeatureFlagRepositoryPort,
} from '../../domain/ports/feature-flag-repository.port';
import { featureFlagNotFound } from '../feature-flag-errors';
import type { FeatureFlagDeletedPayload } from '../../contract';

export class DeleteFeatureFlagCommand extends Command<void> {
  constructor(
    readonly organizationId: string,
    readonly userId: string,
    readonly id: string,
  ) {
    super();
  }
}

@CommandHandler(DeleteFeatureFlagCommand)
export class DeleteFeatureFlagHandler implements ICommandHandler<DeleteFeatureFlagCommand, void> {
  constructor(
    @Inject(FEATURE_FLAG_REPOSITORY) private readonly flags: FeatureFlagRepositoryPort,
    @Inject(TRANSACTION_PORT) private readonly database: TransactionPort,
    @Inject(EVENT_PUBLISHER_PORT) private readonly events: EventPublisherPort,
  ) {}

  async execute(command: DeleteFeatureFlagCommand): Promise<void> {
    const payload: FeatureFlagDeletedPayload = { userId: command.userId };

    await this.database.transaction(async () => {
      const deleted = await this.flags.delete(command.organizationId, command.id);
      if (!deleted) throw featureFlagNotFound();

      await this.events.publish({
        eventId: generateId(),
        eventType: DOMAIN_EVENTS.FEATURE_FLAGS_DELETED,
        aggregateId: command.id,
        occurredAt: new Date(),
        organizationId: command.organizationId,
        payload,
      });
    });
  }
}
