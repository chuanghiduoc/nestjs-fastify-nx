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
  type FeatureFlagUpdateOutcome,
} from '../../domain/ports/feature-flag-repository.port';
import type { FeatureFlagChanges } from '../../domain/entities/feature-flag.entity';
import { toFeatureFlagDto, type FeatureFlagDto } from '../dto/feature-flag.dto';
import { featureFlagChangedConcurrently, featureFlagNotFound } from '../feature-flag-errors';
import type { FeatureFlagUpdatedPayload } from '../../contract';

export interface UpdateFeatureFlagInput {
  readonly organizationId: string;
  readonly userId: string;
  readonly id: string;
  readonly description?: string | null;
  readonly enabled?: boolean;
  readonly rolloutPercentage?: number;
}

export class UpdateFeatureFlagCommand extends Command<FeatureFlagDto> {
  readonly organizationId: string;
  readonly userId: string;
  readonly id: string;
  readonly description?: string | null;
  readonly enabled?: boolean;
  readonly rolloutPercentage?: number;

  constructor(input: UpdateFeatureFlagInput) {
    super();
    this.organizationId = input.organizationId;
    this.userId = input.userId;
    this.id = input.id;
    this.description = input.description;
    this.enabled = input.enabled;
    this.rolloutPercentage = input.rolloutPercentage;
  }
}

function assertApplied(outcome: FeatureFlagUpdateOutcome): void {
  switch (outcome) {
    case 'updated':
      return;
    case 'not_found':
      throw featureFlagNotFound();
    case 'stale':
      throw featureFlagChangedConcurrently();
    default: {
      const unhandled: never = outcome;
      throw new Error(`Unhandled feature flag update outcome: ${String(unhandled)}`);
    }
  }
}

@CommandHandler(UpdateFeatureFlagCommand)
export class UpdateFeatureFlagHandler implements ICommandHandler<
  UpdateFeatureFlagCommand,
  FeatureFlagDto
> {
  constructor(
    @Inject(FEATURE_FLAG_REPOSITORY) private readonly flags: FeatureFlagRepositoryPort,
    @Inject(TRANSACTION_PORT) private readonly database: TransactionPort,
    @Inject(EVENT_PUBLISHER_PORT) private readonly events: EventPublisherPort,
  ) {}

  async execute(command: UpdateFeatureFlagCommand): Promise<FeatureFlagDto> {
    const existing = await this.flags.findById(command.organizationId, command.id);
    if (!existing) throw featureFlagNotFound();

    const changes: FeatureFlagChanges = {
      description: command.description,
      enabled: command.enabled,
      rolloutPercentage: command.rolloutPercentage,
    };
    const updated = existing.withChanges(changes);
    if (updated === existing) return toFeatureFlagDto(existing);
    const payload: FeatureFlagUpdatedPayload = {
      userId: command.userId,
      key: updated.key,
      enabled: updated.enabled,
      previousEnabled: existing.enabled,
      rolloutPercentage: updated.rolloutPercentage,
      previousRolloutPercentage: existing.rolloutPercentage,
      description: updated.description,
    };

    await this.database.transaction(async () => {
      assertApplied(await this.flags.update(updated));

      await this.events.publish({
        eventId: generateId(),
        eventType: DOMAIN_EVENTS.FEATURE_FLAGS_UPDATED,
        aggregateId: updated.id,
        occurredAt: new Date(),
        organizationId: command.organizationId,
        payload,
      });
    });

    return toFeatureFlagDto(updated);
  }
}
