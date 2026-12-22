import { Inject } from '@nestjs/common';
import { Command, CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import {
  AUTHORIZATION_PORT,
  DomainException,
  EVENT_PUBLISHER_PORT,
  type AuthorizationPort,
  type EventPublisherPort,
} from '@nestjs-fastify-nx/core';
import { ERROR_CODES, I18N_KEYS, fieldProblem } from '@nestjs-fastify-nx/contracts';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import {
  ORGANIZATION_MEMBERSHIP_PORT,
  type OrganizationMembershipPort,
} from '@nestjs-fastify-nx/modules/organizations/contract';
import { DOMAIN_EVENTS, generateId } from '@nestjs-fastify-nx/shared';
import {
  API_KEY_REPOSITORY,
  type ApiKeyRepositoryPort,
} from '../../domain/ports/api-key-repository.port';
import { ApiKey } from '../../domain/entities/api-key.entity';
import { toApiKeyDto, type IssuedApiKeyDto } from '../dto/api-key.dto';
import type { ApiKeyIssuedPayload } from '../../contract';

function issuerLeftOrganization(): DomainException {
  return new DomainException(
    fieldProblem({
      kind: 'forbidden',
      code: ERROR_CODES.FORBIDDEN,
      messageKey: I18N_KEYS.errors.auth.insufficient_permissions,
      path: 'organizationId',
      message: 'The issuer is no longer a member of the organization',
    }),
  );
}

export interface CreateApiKeyInput {
  readonly organizationId: string;
  readonly userId: string;
  readonly name: string;
  readonly scopes: readonly string[];
  readonly expiresAt?: Date;
}

export class CreateApiKeyCommand extends Command<IssuedApiKeyDto> {
  readonly organizationId: string;
  readonly userId: string;
  readonly name: string;
  readonly scopes: readonly string[];
  readonly expiresAt?: Date;

  constructor(input: CreateApiKeyInput) {
    super();
    this.organizationId = input.organizationId;
    this.userId = input.userId;
    this.name = input.name;
    this.scopes = input.scopes;
    this.expiresAt = input.expiresAt;
  }
}

@CommandHandler(CreateApiKeyCommand)
export class CreateApiKeyHandler implements ICommandHandler<CreateApiKeyCommand, IssuedApiKeyDto> {
  constructor(
    @Inject(API_KEY_REPOSITORY) private readonly apiKeys: ApiKeyRepositoryPort,
    @Inject(AUTHORIZATION_PORT) private readonly authorization: AuthorizationPort,
    private readonly prisma: PrismaService,
    @Inject(EVENT_PUBLISHER_PORT) private readonly events: EventPublisherPort,
    @Inject(ORGANIZATION_MEMBERSHIP_PORT) private readonly memberships: OrganizationMembershipPort,
  ) {}

  async execute(command: CreateApiKeyCommand): Promise<IssuedApiKeyDto> {
    const grantedToIssuer = await this.authorization.permissionsFor({
      type: 'user',
      userId: command.userId,
      organizationId: command.organizationId,
    });

    const { entity, raw } = ApiKey.issue({
      organizationId: command.organizationId,
      name: command.name,
      scopes: command.scopes,
      createdById: command.userId,
      expiresAt: command.expiresAt ?? null,
      grantedToIssuer,
    });

    const payload: ApiKeyIssuedPayload = {
      userId: command.userId,
      name: entity.name,
      scopes: [...entity.scopes],
      expiresAt: entity.expiresAt?.toISOString() ?? null,
    };

    await this.prisma.transaction(async () => {
      const held = await this.memberships.holdMembership(command.organizationId, command.userId);
      if (!held) throw issuerLeftOrganization();
      await this.apiKeys.create(entity);
      await this.events.publish({
        eventId: generateId(),
        eventType: DOMAIN_EVENTS.API_KEYS_ISSUED,
        aggregateId: entity.id,
        occurredAt: new Date(),
        organizationId: command.organizationId,
        payload,
      });
    });

    return { ...toApiKeyDto(entity), key: raw };
  }
}
