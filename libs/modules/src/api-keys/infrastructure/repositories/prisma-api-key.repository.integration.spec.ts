import { setTimeout as sleep } from 'node:timers/promises';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMigratedTestDatabase, DatabaseCleaner } from '@nestjs-fastify-nx/testing';
import type { TestDatabase } from '@nestjs-fastify-nx/testing';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import type { AuthorizationPort, EventPublisherPort } from '@nestjs-fastify-nx/core';
import { generateId, PERMISSIONS, SYSTEM_ROLES } from '@nestjs-fastify-nx/shared';
import {
  CreateApiKeyCommand,
  CreateApiKeyHandler,
} from '../../application/commands/create-api-key';
import { ApiKey, type ApiKeyProps } from '../../domain/entities/api-key.entity';
import { PrismaApiKeyRepository } from './prisma-api-key.repository';

const ORG_A = '019dd1a5-9235-70db-8d57-540700000001';
const ORG_B = '019dd1a5-9235-70db-8d57-540700000002';
const USER_ID = '019dd1a5-9235-70db-8d57-540700000003';

const CREATED_AT = new Date('2026-08-01T00:00:00.000Z');

function apiKey(id: string, overrides: Partial<ApiKeyProps> = {}): ApiKey {
  const createdAt = overrides.createdAt ?? CREATED_AT;
  return ApiKey.reconstitute({
    id,
    organizationId: ORG_A,
    name: 'CI bot',
    prefix: `sk_${id.slice(-8)}`,
    keyHash: id.replaceAll('-', '').padEnd(64, '0'),
    scopes: [PERMISSIONS.FILE_READ],
    createdById: USER_ID,
    lastUsedAt: null,
    expiresAt: null,
    revokedAt: null,
    createdAt,
    updatedAt: createdAt,
    ...overrides,
  });
}

describe('PrismaApiKeyRepository (integration)', () => {
  let database: TestDatabase;
  let prisma: PrismaService;
  let repository: PrismaApiKeyRepository;
  let cleaner: DatabaseCleaner;

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    const dbUrl = database.url;
    process.env['DATABASE_URL'] = dbUrl;

    prisma = new PrismaService();
    await prisma.onModuleInit();
    repository = new PrismaApiKeyRepository(prisma);
    cleaner = new DatabaseCleaner(prisma.db);
  }, 90_000);

  afterAll(async () => {
    await prisma?.onApplicationShutdown();
    await database?.drop();
  });

  beforeEach(async () => {
    await cleaner.truncateAll();
    await prisma.db.user.create({
      data: { id: USER_ID, name: 'Owner', email: 'owner@api-keys.local' },
    });
    await prisma.db.organization.createMany({
      data: [
        { id: ORG_A, name: 'Keys Org', slug: 'keys-org' },
        { id: ORG_B, name: 'Other Keys', slug: 'other-keys' },
      ],
    });
    await prisma.db.member.createMany({
      data: [ORG_A, ORG_B].map((organizationId) => ({
        organizationId,
        userId: USER_ID,
        role: SYSTEM_ROLES.OWNER,
      })),
    });
  });

  it('persists only the digest of an issued key', async () => {
    const { entity, raw } = ApiKey.issue({
      organizationId: ORG_A,
      name: 'CI bot',
      scopes: [PERMISSIONS.FEATURE_FLAG_READ],
      createdById: USER_ID,
      grantedToIssuer: [PERMISSIONS.FEATURE_FLAG_READ],
    });

    await repository.create(entity);

    const row = await prisma.db.apiKey.findUniqueOrThrow({ where: { id: entity.id } });
    expect(row.keyHash).toBe(entity.keyHash);
    expect(row.prefix).toBe(entity.prefix);
    expect(row.scopes).toEqual([PERMISSIONS.FEATURE_FLAG_READ]);
    expect(JSON.stringify(row)).not.toContain(raw);
  });

  it('lists keys from the primary, not from a replica that is behind', async () => {
    const staleReplica = await createMigratedTestDatabase();
    vi.stubEnv('DATABASE_REPLICA_URL', staleReplica.url);
    const routed = new PrismaService();
    try {
      await routed.onModuleInit();
      const { entity } = ApiKey.issue({
        organizationId: ORG_A,
        name: 'CI bot',
        scopes: [PERMISSIONS.FEATURE_FLAG_READ],
        createdById: USER_ID,
        grantedToIssuer: [PERMISSIONS.FEATURE_FLAG_READ],
      });
      await repository.create(entity);

      const page = await new PrismaApiKeyRepository(routed).findAllCursor({
        organizationId: ORG_A,
        limit: 10,
        includeRevoked: false,
      });

      expect(page.items.map(({ id }) => id)).toEqual([entity.id]);
    } finally {
      vi.unstubAllEnvs();
      await routed.onApplicationShutdown();
      await staleReplica.drop();
    }
  });

  describe('issuance while the issuer leaves', () => {
    const BLOCKED_STATEMENT_MS = 300;

    function issueWith(publish: () => Promise<void>): Promise<unknown> {
      const handler = new CreateApiKeyHandler(
        repository,
        {
          permissionsFor: () => Promise.resolve([PERMISSIONS.FEATURE_FLAG_READ]),
        } as unknown as AuthorizationPort,
        prisma,
        { publish } as unknown as EventPublisherPort,
      );
      return handler.execute(
        new CreateApiKeyCommand({
          organizationId: ORG_A,
          userId: USER_ID,
          name: 'CI bot',
          scopes: [PERMISSIONS.FEATURE_FLAG_READ],
        }),
      );
    }

    async function leave(): Promise<void> {
      await prisma.db.member.deleteMany({ where: { userId: USER_ID } });
    }

    it('leaves no live key when the last member goes before the key is committed', async () => {
      let departure: Promise<void> = Promise.resolve();

      await issueWith(async () => {
        departure = leave();
        await Promise.race([departure, sleep(BLOCKED_STATEMENT_MS)]);
      });
      await departure;

      expect(await prisma.db.apiKey.count()).toBe(1);
      expect(await prisma.db.apiKey.count({ where: { revokedAt: null } })).toBe(0);
    });

    it('refuses an issuer who is no longer a member', async () => {
      await leave();

      await expect(issueWith(() => Promise.resolve())).rejects.toMatchObject({
        kind: 'forbidden',
      });
      expect(await prisma.db.apiKey.count()).toBe(0);
    });

    it('refuses an issuer whose account is deleted at the same time', async () => {
      let refusal: Promise<unknown> = Promise.resolve();

      await prisma.db.$transaction(async (deletion) => {
        await deletion.user.delete({ where: { id: USER_ID } });
        refusal = issueWith(() => Promise.resolve()).catch((error: unknown) => error);
        await Promise.race([refusal, sleep(BLOCKED_STATEMENT_MS)]);
      });

      expect(await refusal).toMatchObject({ kind: 'forbidden' });
      expect(await prisma.db.apiKey.count()).toBe(0);
    });

    it('refuses an issuer whose organization is deleted at the same time', async () => {
      let refusal: Promise<unknown> = Promise.resolve();

      await prisma.db.$transaction(async (deletion) => {
        await deletion.organization.delete({ where: { id: ORG_A } });
        refusal = issueWith(() => Promise.resolve()).catch((error: unknown) => error);
        await Promise.race([refusal, sleep(BLOCKED_STATEMENT_MS)]);
      });

      expect(await refusal).toMatchObject({ kind: 'forbidden' });
    });
  });

  it('refuses a key without an issuer', async () => {
    const key = apiKey('019dd1a5-9235-70db-8d57-540700000071', { createdById: null });

    await expect(repository.create(key)).rejects.toMatchObject({ kind: 'forbidden' });
  });

  it('refuses an issuer who is a member of another organization only', async () => {
    await prisma.db.member.deleteMany({ where: { organizationId: ORG_A } });

    await expect(
      repository.create(apiKey('019dd1a5-9235-70db-8d57-540700000081')),
    ).rejects.toMatchObject({ kind: 'forbidden' });
  });

  it('hides revoked keys unless includeRevoked is true', async () => {
    const liveId = '019dd1a5-9235-70db-8d57-54070000000a';
    const revokedId = '019dd1a5-9235-70db-8d57-54070000000b';
    await repository.create(apiKey(liveId));
    await repository.create(apiKey(revokedId));
    await repository.revoke(ORG_A, revokedId, new Date());

    const live = await repository.findAllCursor({
      organizationId: ORG_A,
      limit: 10,
      includeRevoked: false,
    });
    const all = await repository.findAllCursor({
      organizationId: ORG_A,
      limit: 10,
      includeRevoked: true,
    });

    expect(live.items.map((key) => key.id)).toEqual([liveId]);
    expect(all.items.map((key) => key.id).sort()).toEqual([liveId, revokedId].sort());
  });

  it('resumes after the keyset cursor and reports hasMore', async () => {
    const olderId = '019dd1a5-9235-70db-8d57-540700000011';
    const newerLowId = '019dd1a5-9235-70db-8d57-540700000012';
    const newerHighId = '019dd1a5-9235-70db-8d57-540700000013';
    const newerTime = new Date('2026-08-02T00:00:00.000Z');
    await repository.create(apiKey(olderId, { createdAt: CREATED_AT }));
    await repository.create(apiKey(newerLowId, { createdAt: newerTime }));
    await repository.create(apiKey(newerHighId, { createdAt: newerTime }));

    const first = await repository.findAllCursor({
      organizationId: ORG_A,
      limit: 2,
      includeRevoked: false,
    });

    expect(first.items.map((key) => key.id)).toEqual([newerHighId, newerLowId]);
    expect(first.hasMore).toBe(true);

    const last = first.items[first.items.length - 1];
    const second = await repository.findAllCursor({
      organizationId: ORG_A,
      limit: 2,
      includeRevoked: false,
      startingAfter: { createdAt: last.createdAt, id: last.id },
    });

    expect(second.items.map((key) => key.id)).toEqual([olderId]);
    expect(second.hasMore).toBe(false);
  });

  it('finds a key by its digest, a revoked key included', async () => {
    const id = '019dd1a5-9235-70db-8d57-540700000041';
    const key = apiKey(id);
    await repository.create(key);
    const revokedAt = new Date('2026-08-03T00:00:00.000Z');
    await repository.revoke(ORG_A, id, revokedAt);

    const found = await repository.findByHash(key.keyHash);

    expect(found?.id).toBe(id);
    expect(found?.revokedAt).toEqual(revokedAt);
    await expect(repository.findByHash('unknown')).resolves.toBeNull();
  });

  it('records the last use of one key', async () => {
    const usedId = '019dd1a5-9235-70db-8d57-540700000051';
    const idleId = '019dd1a5-9235-70db-8d57-540700000052';
    await repository.create(apiKey(usedId));
    await repository.create(apiKey(idleId));
    const usedAt = new Date('2026-08-04T00:00:00.000Z');

    await repository.recordUse(usedId, usedAt);

    const rows = await prisma.db.apiKey.findMany({ select: { id: true, lastUsedAt: true } });
    expect(new Map(rows.map(({ id, lastUsedAt }) => [id, lastUsedAt]))).toEqual(
      new Map([
        [usedId, usedAt],
        [idleId, null],
      ]),
    );
  });

  it('moves the last use only when the stored one is a minute old', async () => {
    const id = generateId();
    await repository.create(apiKey(id));
    const firstUse = new Date('2026-08-04T00:00:00.000Z');
    const withinMinute = new Date('2026-08-04T00:00:59.999Z');
    const minuteLater = new Date('2026-08-04T00:01:00.000Z');
    const storedUse = async () =>
      (await prisma.db.apiKey.findUniqueOrThrow({ where: { id } })).lastUsedAt;

    await repository.recordUse(id, firstUse);
    await repository.recordUse(id, withinMinute);
    expect(await storedUse()).toEqual(firstUse);

    await repository.recordUse(id, minuteLater);
    expect(await storedUse()).toEqual(minuteLater);
  });

  it('ignores the use of a key that no longer exists', async () => {
    await expect(
      repository.recordUse('019dd1a5-9235-70db-8d57-540700000061', new Date()),
    ).resolves.toBeUndefined();
  });

  it('scopes the existence check to the organization', async () => {
    const id = '019dd1a5-9235-70db-8d57-540700000021';
    await repository.create(apiKey(id));

    expect(await repository.exists(ORG_A, id)).toBe(true);
    expect(await repository.exists(ORG_B, id)).toBe(false);
  });

  it('keeps one organization out of another listing and revocation', async () => {
    const foreignId = '019dd1a5-9235-70db-8d57-540700000031';
    await repository.create(apiKey(foreignId, { organizationId: ORG_B }));

    const listing = await repository.findAllCursor({
      organizationId: ORG_A,
      limit: 10,
      includeRevoked: true,
    });

    expect(listing.items).toEqual([]);
    expect(await repository.revoke(ORG_A, foreignId, new Date())).toBe(false);
    expect(await repository.revoke(ORG_B, foreignId, new Date())).toBe(true);
    expect(await repository.revoke(ORG_B, foreignId, new Date())).toBe(false);
  });
}, 90_000);
