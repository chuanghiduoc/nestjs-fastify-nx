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
import type { Term } from './term.entity';
import { toTermDto, type TermDto } from './term.types';
import { termNotFound } from './term-errors';
import type { TermPublishedPayload } from './contract';

export class PublishTermCommand extends Command<TermDto> {
  constructor(
    readonly userId: string,
    readonly id: string,
  ) {
    super();
  }
}

@CommandHandler(PublishTermCommand)
export class PublishTermHandler implements ICommandHandler<PublishTermCommand, TermDto> {
  constructor(
    @Inject(TERM_REPOSITORY) private readonly terms: TermRepositoryPort,
    @Inject(TRANSACTION_PORT) private readonly database: TransactionPort,
    @Inject(EVENT_PUBLISHER_PORT) private readonly events: EventPublisherPort,
  ) {}

  async execute(command: PublishTermCommand): Promise<TermDto> {
    const existing = await this.terms.findById(command.id);
    if (!existing) throw termNotFound();

    const published = await this.publishIfDraft(existing, command.userId);

    return toTermDto(published);
  }

  private async publishIfDraft(existing: Term, userId: string): Promise<Term> {
    if (existing.isPublished) return existing;

    const now = new Date();
    const candidate = existing.publishedAtOrNow(now);
    if (await this.publishWithEvent(candidate, userId, now)) return candidate;

    const stored = await this.terms.findById(existing.id);
    if (!stored) throw termNotFound();
    return stored;
  }

  private async publishWithEvent(term: Term, userId: string, publishedAt: Date): Promise<boolean> {
    const payload: TermPublishedPayload = {
      userId,
      type: term.type,
      version: term.version,
      publishedAt: publishedAt.toISOString(),
    };

    return this.database.transaction(async () => {
      const published = await this.terms.publish(term.id, publishedAt);
      if (!published) return false;

      await this.events.publish({
        eventId: generateId(),
        eventType: DOMAIN_EVENTS.TERMS_PUBLISHED,
        aggregateId: term.id,
        occurredAt: publishedAt,
        organizationId: null,
        payload,
      });
      return true;
    });
  }
}
