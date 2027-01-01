import { Injectable } from '@nestjs/common';
import { CommandBus } from '@nestjs/cqrs';
import { OnEvent } from '@nestjs/event-emitter';
import { DomainException } from '@nestjs-fastify-nx/core';
import type { DomainEvent } from '@nestjs-fastify-nx/core';
import { ERROR_CODES } from '@nestjs-fastify-nx/contracts';
import { z } from 'zod';
import { RecordAuditLogCommand } from '../commands/record-audit-log';
import { AUDITED_EVENT_STREAMS } from './audited-event-streams';

const configurationEventActorSchema = z.looseObject({
  userId: z.uuid().optional(),
});

@Injectable()
export class AuditLogListener {
  constructor(private readonly commandBus: CommandBus) {}

  // Audit records every users.* event, including ones whose payload this context does not model —
  // unknown keys pass through into metadata rather than being validated away.
  @OnEvent(AUDITED_EVENT_STREAMS.USERS, { async: true, promisify: true, suppressErrors: false })
  async handleUserEvent(event: DomainEvent): Promise<void> {
    const { ip, userAgent, actorId, ...metadata } = event.payload;

    // Errors propagate to EventBusService.publish; the outbox relay marks lastError.
    await this.commandBus.execute(
      new RecordAuditLogCommand({
        eventId: event.eventId,
        organizationId: event.organizationId ?? null,
        userId: typeof actorId === 'string' ? actorId : event.aggregateId,
        action: event.eventType,
        resource: 'user',
        metadata: {
          ...metadata,
          ...(actorId ? { resourceId: event.aggregateId } : {}),
          eventId: event.eventId,
        },
        ipAddress: typeof ip === 'string' ? ip : null,
        userAgent: typeof userAgent === 'string' ? userAgent : null,
        occurredAt: event.occurredAt,
      }),
    );
  }

  // On this stream `aggregateId` is the organization and the payload names the affected member.
  // The payload has no actor when the system or an API key made the change, or when the row is older
  // than this field. userId is then null.
  @OnEvent(AUDITED_EVENT_STREAMS.ORGANIZATIONS, {
    async: true,
    promisify: true,
    suppressErrors: false,
  })
  async handleOrganizationEvent(event: DomainEvent): Promise<void> {
    const { userId: memberUserId, actorId, ...metadata } = event.payload;
    const affectedUserId = typeof memberUserId === 'string' ? memberUserId : null;

    await this.commandBus.execute(
      new RecordAuditLogCommand({
        eventId: event.eventId,
        organizationId: event.organizationId ?? event.aggregateId,
        userId: typeof actorId === 'string' ? actorId : null,
        action: event.eventType,
        resource: 'organization',
        metadata: {
          ...metadata,
          ...(affectedUserId ? { memberUserId: affectedUserId } : {}),
          eventId: event.eventId,
          organizationId: event.aggregateId,
        },
        ipAddress: null,
        userAgent: null,
        occurredAt: event.occurredAt,
      }),
    );
  }

  @OnEvent(AUDITED_EVENT_STREAMS.FEATURE_FLAGS, {
    async: true,
    promisify: true,
    suppressErrors: false,
  })
  async handleFeatureFlagEvent(event: DomainEvent): Promise<void> {
    await this.recordConfigurationEvent(event, 'feature_flag');
  }

  @OnEvent(AUDITED_EVENT_STREAMS.API_KEYS, {
    async: true,
    promisify: true,
    suppressErrors: false,
  })
  async handleApiKeyEvent(event: DomainEvent): Promise<void> {
    await this.recordConfigurationEvent(event, 'api_key');
  }

  @OnEvent(AUDITED_EVENT_STREAMS.TERMS, {
    async: true,
    promisify: true,
    suppressErrors: false,
  })
  async handleTermEvent(event: DomainEvent): Promise<void> {
    await this.recordConfigurationEvent(event, 'term');
  }

  @OnEvent(AUDITED_EVENT_STREAMS.FILES, {
    async: true,
    promisify: true,
    suppressErrors: false,
  })
  async handleFileEvent(event: DomainEvent): Promise<void> {
    await this.recordConfigurationEvent(event, 'file');
  }

  private async recordConfigurationEvent(event: DomainEvent, resource: string): Promise<void> {
    const parsed = configurationEventActorSchema.safeParse(event.payload);
    if (!parsed.success) {
      throw new DomainException({
        kind: 'malformed',
        code: ERROR_CODES.BUSINESS_RULE_VIOLATION,
        title: 'Invalid domain event',
        permanent: true,
        violations: [
          {
            path: 'payload',
            code: ERROR_CODES.BUSINESS_RULE_VIOLATION,
            message: 'Configuration event payload is not deliverable',
          },
        ],
      });
    }

    const { userId: actorUserId, ...metadata } = parsed.data;

    await this.commandBus.execute(
      new RecordAuditLogCommand({
        eventId: event.eventId,
        organizationId: event.organizationId ?? null,
        userId: actorUserId ?? null,
        action: event.eventType,
        resource,
        metadata: { ...metadata, eventId: event.eventId, resourceId: event.aggregateId },
        ipAddress: null,
        userAgent: null,
        occurredAt: event.occurredAt,
      }),
    );
  }
}
