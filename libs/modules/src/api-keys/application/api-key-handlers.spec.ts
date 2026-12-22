import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthorizationPort, EventPublisherPort } from '@nestjs-fastify-nx/core';
import type { PrismaService } from '@nestjs-fastify-nx/infra/database';
import type { OrganizationMembershipPort } from '@nestjs-fastify-nx/modules/organizations/contract';
import { DOMAIN_EVENTS, PERMISSIONS, type Permission } from '@nestjs-fastify-nx/shared';
import { ApiKey } from '../domain/entities/api-key.entity';
import { InMemoryApiKeyRepository } from '../testing/in-memory-api-key-repository';
import { ApiKeyIssuerService } from './api-key-issuer.service';
import { CreateApiKeyHandler } from './commands/create-api-key';
import { CreateApiKeyCommand } from './commands/create-api-key';
import { RevokeApiKeyHandler } from './commands/revoke-api-key';
import { RevokeApiKeyCommand } from './commands/revoke-api-key';
import { ListApiKeysHandler } from './queries/list-api-keys';
import { ListApiKeysQuery } from './queries/list-api-keys';
import { apiKeyIssuedPayloadSchema, apiKeyRevokedPayloadSchema } from '../contract';

const ORG_ID = '019dd1a5-9235-70db-8d57-54ef90900001';
const OTHER_ORG_ID = '019dd1a5-9235-70db-8d57-54ef90900002';
const USER_ID = '019dd1a5-9235-70db-8d57-54ef90900003';

const prismaDouble = {
  transaction: (fn: () => Promise<unknown>) => fn(),
} as unknown as PrismaService;

const issuerIsMember: OrganizationMembershipPort = {
  holdMembership: () => Promise.resolve(true),
};

function eventsDouble(): EventPublisherPort & { publish: ReturnType<typeof vi.fn> } {
  return {
    publish: vi.fn(),
    publishAll: vi.fn(),
  } as unknown as EventPublisherPort & { publish: ReturnType<typeof vi.fn> };
}

function publishedPayload(events: ReturnType<typeof eventsDouble>): unknown {
  const [event] = events.publish.mock.calls[0] as [{ payload: unknown }];
  return event.payload;
}

function authorizationHolding(permissions: readonly Permission[]): AuthorizationPort {
  return {
    permissionsFor: vi.fn().mockResolvedValue(permissions),
  } as unknown as AuthorizationPort;
}

function issuerHolding(permissions: readonly Permission[]): ApiKeyIssuerService {
  return new ApiKeyIssuerService(authorizationHolding(permissions), issuerIsMember);
}

function seedKey(repository: InMemoryApiKeyRepository, organizationId = ORG_ID): ApiKey {
  const { entity } = ApiKey.issue({
    organizationId,
    name: 'seeded',
    scopes: [PERMISSIONS.FEATURE_FLAG_READ],
    createdById: USER_ID,
    grantedToIssuer: [PERMISSIONS.FEATURE_FLAG_READ],
  });
  repository.seed(entity);
  return entity;
}

describe('CreateApiKeyHandler', () => {
  let repository: InMemoryApiKeyRepository;

  beforeEach(() => {
    repository = new InMemoryApiKeyRepository();
  });

  it('returns the raw key exactly once and persists only its digest', async () => {
    const handler = new CreateApiKeyHandler(
      repository,
      issuerHolding([PERMISSIONS.FEATURE_FLAG_READ]),
      prismaDouble,
      eventsDouble(),
    );

    const issued = await handler.execute(
      new CreateApiKeyCommand({
        organizationId: ORG_ID,
        userId: USER_ID,
        name: 'CI bot',
        scopes: [PERMISSIONS.FEATURE_FLAG_READ],
      }),
    );

    expect(issued.key).toBeTruthy();
    const listed = await repository.findAllCursor({
      organizationId: ORG_ID,
      limit: 10,
      includeRevoked: false,
    });
    expect(listed.items).toHaveLength(1);
    expect(JSON.stringify(issued)).not.toContain(listed.items[0].keyHash);
  });

  it('records an api_keys.issued audit event with the actor', async () => {
    const events = eventsDouble();
    const handler = new CreateApiKeyHandler(
      repository,
      issuerHolding([PERMISSIONS.FEATURE_FLAG_READ]),
      prismaDouble,
      events,
    );

    await handler.execute(
      new CreateApiKeyCommand({
        organizationId: ORG_ID,
        userId: USER_ID,
        name: 'CI bot',
        scopes: [PERMISSIONS.FEATURE_FLAG_READ],
      }),
    );

    expect(events.publish).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: DOMAIN_EVENTS.API_KEYS_ISSUED,
        organizationId: ORG_ID,
        payload: expect.objectContaining({ userId: USER_ID, name: 'CI bot' }),
      }),
    );
    expect(apiKeyIssuedPayloadSchema.safeParse(publishedPayload(events)).success).toBe(true);
  });

  it('refuses a scope the caller does not hold', async () => {
    const handler = new CreateApiKeyHandler(
      repository,
      issuerHolding([PERMISSIONS.FEATURE_FLAG_READ]),
      prismaDouble,
      eventsDouble(),
    );

    const execute = handler.execute(
      new CreateApiKeyCommand({
        organizationId: ORG_ID,
        userId: USER_ID,
        name: 'escalating',
        scopes: [PERMISSIONS.ORGANIZATION_DELETE],
      }),
    );

    await expect(execute).rejects.toMatchObject({ kind: 'validation' });
  });

  it('resolves the issuer permissions for the caller in their own organization', async () => {
    const authorization = authorizationHolding([PERMISSIONS.FEATURE_FLAG_READ]);
    const handler = new CreateApiKeyHandler(
      repository,
      new ApiKeyIssuerService(authorization, issuerIsMember),
      prismaDouble,
      eventsDouble(),
    );

    await handler.execute(
      new CreateApiKeyCommand({
        organizationId: ORG_ID,
        userId: USER_ID,
        name: 'CI bot',
        scopes: [PERMISSIONS.FEATURE_FLAG_READ],
      }),
    );

    expect(authorization.permissionsFor).toHaveBeenCalledWith({
      type: 'user',
      userId: USER_ID,
      organizationId: ORG_ID,
    });
  });
});

describe('RevokeApiKeyHandler', () => {
  let repository: InMemoryApiKeyRepository;

  beforeEach(() => {
    repository = new InMemoryApiKeyRepository();
  });

  it('revokes a live key', async () => {
    const key = seedKey(repository);

    await new RevokeApiKeyHandler(repository, prismaDouble, eventsDouble()).execute(
      new RevokeApiKeyCommand(ORG_ID, USER_ID, key.id),
    );

    expect(repository.isRevoked(key.id)).toBe(true);
  });

  it('records an api_keys.revoked audit event with the actor', async () => {
    const key = seedKey(repository);
    const events = eventsDouble();

    await new RevokeApiKeyHandler(repository, prismaDouble, events).execute(
      new RevokeApiKeyCommand(ORG_ID, USER_ID, key.id),
    );

    expect(events.publish).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: DOMAIN_EVENTS.API_KEYS_REVOKED,
        organizationId: ORG_ID,
        aggregateId: key.id,
        payload: expect.objectContaining({ userId: USER_ID }),
      }),
    );
    expect(apiKeyRevokedPayloadSchema.safeParse(publishedPayload(events)).success).toBe(true);
  });

  it('is a no-op when the key is already revoked', async () => {
    const key = seedKey(repository);
    const handler = new RevokeApiKeyHandler(repository, prismaDouble, eventsDouble());
    await handler.execute(new RevokeApiKeyCommand(ORG_ID, USER_ID, key.id));

    await expect(
      handler.execute(new RevokeApiKeyCommand(ORG_ID, USER_ID, key.id)),
    ).resolves.toBeUndefined();
  });

  it('answers not_found for a key of another organization', async () => {
    const key = seedKey(repository, OTHER_ORG_ID);

    const execute = new RevokeApiKeyHandler(repository, prismaDouble, eventsDouble()).execute(
      new RevokeApiKeyCommand(ORG_ID, USER_ID, key.id),
    );

    await expect(execute).rejects.toMatchObject({ kind: 'not_found' });
  });
});

describe('ListApiKeysHandler', () => {
  let repository: InMemoryApiKeyRepository;

  beforeEach(() => {
    repository = new InMemoryApiKeyRepository();
  });

  it('never projects the stored digest', async () => {
    seedKey(repository);

    const result = await new ListApiKeysHandler(repository).execute(
      new ListApiKeysQuery(ORG_ID, 20),
    );

    expect(result.data).toHaveLength(1);
    expect(Object.keys(result.data[0])).not.toContain('keyHash');
    expect(Object.keys(result.data[0])).not.toContain('key');
  });

  it('rejects a malformed cursor', async () => {
    const execute = new ListApiKeysHandler(repository).execute(
      new ListApiKeysQuery(ORG_ID, 20, { startingAfter: 'nope!' }),
    );

    await expect(execute).rejects.toMatchObject({ kind: 'malformed' });
  });
});
