import { Inject } from '@nestjs/common';
import { Command, CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import {
  EVENT_PUBLISHER_PORT,
  type EventPublisherPort,
  TRANSACTION_PORT,
  type TransactionPort,
} from '@nestjs-fastify-nx/core';
import { DOMAIN_EVENTS, generateId } from '@nestjs-fastify-nx/shared';
import { TERM_REPOSITORY, type TermRepositoryPort } from './term-repository.port';
import { Term, type TermType } from './term.entity';
import { toTermDto, type TermDto } from './term.types';
import type { TermCreatedPayload } from './contract';

export interface CreateTermInput {
  readonly userId: string;
  readonly type: TermType;
  readonly version: string;
  readonly content: string;
  readonly publish?: boolean;
}

export class CreateTermCommand extends Command<TermDto> {
  readonly userId: string;
  readonly type: TermType;
  readonly version: string;
  readonly content: string;
  readonly publish: boolean;

  constructor(input: CreateTermInput) {
    super();
    this.userId = input.userId;
    this.type = input.type;
    this.version = input.version;
    this.content = input.content;
    this.publish = input.publish ?? false;
  }
}

@CommandHandler(CreateTermCommand)
export class CreateTermHandler implements ICommandHandler<CreateTermCommand, TermDto> {
  constructor(
    @Inject(TERM_REPOSITORY) private readonly terms: TermRepositoryPort,
    @Inject(TRANSACTION_PORT) private readonly database: TransactionPort,
    @Inject(EVENT_PUBLISHER_PORT) private readonly events: EventPublisherPort,
  ) {}

  async execute(command: CreateTermCommand): Promise<TermDto> {
    const term = Term.create({
      type: command.type,
      version: command.version,
      content: command.content,
      publishedAt: command.publish ? new Date() : null,
    });

    const payload: TermCreatedPayload = {
      userId: command.userId,
      type: term.type,
      version: term.version,
      publishedAt: term.publishedAt?.toISOString() ?? null,
    };

    await this.database.transaction(async () => {
      await this.terms.create(term);
      await this.events.publish({
        eventId: generateId(),
        eventType: DOMAIN_EVENTS.TERMS_CREATED,
        aggregateId: term.id,
        occurredAt: term.createdAt,
        organizationId: null,
        payload,
      });
    });

    return toTermDto(term);
  }
}
