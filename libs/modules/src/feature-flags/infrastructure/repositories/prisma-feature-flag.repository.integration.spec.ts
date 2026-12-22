import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import {
  createMigratedTestDatabase,
  DatabaseCleaner,
  systemScoped,
} from '@nestjs-fastify-nx/testing';
import type { TestDatabase } from '@nestjs-fastify-nx/testing';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import { generateId } from '@nestjs-fastify-nx/shared';
import { FeatureFlag, MAX_FLAGS_PER_ORGANIZATION } from '../../domain/entities/feature-flag.entity';
import { PrismaFeatureFlagRepository } from './prisma-feature-flag.repository';

const ORG_ID = '019dd1a5-9235-70db-8d57-540400000001';
const OTHER_ORG_ID = '019dd1a5-9235-70db-8d57-540400000002';

function flag(id: string, key: string, organizationId = ORG_ID): FeatureFlag {
  return FeatureFlag.create({
    id,
    organizationId,
    key,
    description: 'before',
    enabled: false,
    rolloutPercentage: 40,
  });
}

describe('PrismaFeatureFlagRepository (integration)', () => {
  let database: TestDatabase;
  let prisma: PrismaService;
  let repository: PrismaFeatureFlagRepository;
  let cleaner: DatabaseCleaner;

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    const dbUrl = database.url;
    process.env['DATABASE_URL'] = dbUrl;

    prisma = new PrismaService();
    await prisma.onModuleInit();
    repository = systemScoped(prisma, new PrismaFeatureFlagRepository(prisma));
    cleaner = new DatabaseCleaner(prisma.db);
  }, 90_000);

  afterAll(async () => {
    await prisma?.onApplicationShutdown();
    await database?.drop();
  });

  beforeEach(async () => {
    await cleaner.truncateAll();
    await prisma.db.organization.createMany({
      data: [
        { id: ORG_ID, name: 'Flags Org', slug: 'flags-org' },
        { id: OTHER_ORG_ID, name: 'Other Flags', slug: 'flags-other' },
      ],
    });
  });

  it('translates a duplicate key into a domain conflict', async () => {
    await repository.create(flag('019dd1a5-9235-70db-8d57-54040000000a', 'checkout.new-flow'));

    await expect(
      repository.create(flag('019dd1a5-9235-70db-8d57-54040000000b', 'checkout.new-flow')),
    ).rejects.toMatchObject({ code: 'feature_flag_key_taken' });
  });

  describe('at the flag limit', () => {
    async function fillFlags(count: number): Promise<void> {
      await prisma.db.featureFlag.createMany({
        data: Array.from({ length: count }, (_, index) => ({
          organizationId: ORG_ID,
          key: `filler-${index}`,
        })),
      });
    }

    it('refuses a flag above the limit and leaves other organizations alone', async () => {
      await fillFlags(MAX_FLAGS_PER_ORGANIZATION);

      await expect(repository.create(flag(generateId(), 'one.more'))).rejects.toMatchObject({
        code: 'feature_flag_limit_reached',
      });
      await expect(
        repository.create(flag(generateId(), 'one.more', OTHER_ORG_ID)),
      ).resolves.toBeUndefined();
    });

    it('lets one of two concurrent requests take the last place', async () => {
      await fillFlags(MAX_FLAGS_PER_ORGANIZATION - 1);

      const results = await Promise.allSettled([
        repository.create(flag(generateId(), 'first.flag')),
        repository.create(flag(generateId(), 'second.flag')),
      ]);

      expect(results.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
      expect(await prisma.db.featureFlag.count({ where: { organizationId: ORG_ID } })).toBe(
        MAX_FLAGS_PER_ORGANIZATION,
      );
    });
  });

  it('scopes reads and deletes to the organization', async () => {
    const id = '019dd1a5-9235-70db-8d57-54040000000c';
    await repository.create(flag(id, 'mine.flag'));
    await repository.create(
      flag('019dd1a5-9235-70db-8d57-54040000000d', 'theirs.flag', OTHER_ORG_ID),
    );

    expect(await repository.findById(ORG_ID, id)).not.toBeNull();
    expect(await repository.findById(OTHER_ORG_ID, id)).toBeNull();
    expect(await repository.findAll(ORG_ID)).toHaveLength(1);
    expect(await repository.delete(OTHER_ORG_ID, id)).toBe(false);
    expect(await repository.findById(ORG_ID, id)).not.toBeNull();
  });

  it('applies a partial update without clearing untouched fields', async () => {
    const id = '019dd1a5-9235-70db-8d57-54040000000e';
    await repository.create(flag(id, 'partial.flag'));
    const stored = await repository.findById(ORG_ID, id);
    if (!stored) throw new Error('flag fixture was not created');

    expect(await repository.update(stored.withChanges({ enabled: true }))).toBe('updated');
    const updated = await repository.findById(ORG_ID, id);

    expect(updated?.enabled).toBe(true);
    expect(updated?.rolloutPercentage).toBe(40);
    expect(updated?.description).toBe('before');
    expect(updated?.version).toBe(stored.version + 1);
  });

  it('lets the first of two updates from the same read win and reports the second as stale', async () => {
    const id = '019dd1a5-9235-70db-8d57-540400000021';
    await repository.create(flag(id, 'raced.flag'));
    const read = await repository.findById(ORG_ID, id);
    if (!read) throw new Error('flag fixture was not created');

    expect(await repository.update(read.withChanges({ rolloutPercentage: 10 }))).toBe('updated');
    expect(await repository.update(read.withChanges({ enabled: true }))).toBe('stale');

    const stored = await repository.findById(ORG_ID, id);
    expect(stored?.rolloutPercentage).toBe(10);
    expect(stored?.enabled).toBe(false);
    expect(stored?.version).toBe(read.version + 1);
  });

  it('reports not_found for a deleted flag and for a flag of another organization', async () => {
    const id = '019dd1a5-9235-70db-8d57-540400000022';
    await repository.create(flag(id, 'theirs.flag', OTHER_ORG_ID));
    const hijack = flag(id, 'theirs.flag', ORG_ID);

    expect(await repository.update(hijack)).toBe('not_found');

    const gone = flag('019dd1a5-9235-70db-8d57-540400000023', 'gone.flag');
    expect(await repository.update(gone)).toBe('not_found');
  });

  it('makes a freshly written flag visible to findAll and findById', async () => {
    const id = '019dd1a5-9235-70db-8d57-54040000000f';
    await repository.create(flag(id, 'read.after.write'));

    expect((await repository.findById(ORG_ID, id))?.key).toBe('read.after.write');
    expect((await repository.findAll(ORG_ID)).map((stored) => stored.id)).toEqual([id]);
  });

  it('paginates same-timestamp flags on the id tiebreaker', async () => {
    const sameTime = new Date('2026-07-01T00:00:00.000Z');
    const base = {
      organizationId: ORG_ID,
      description: null,
      enabled: true,
      rolloutPercentage: 100,
      createdAt: sameTime,
      updatedAt: sameTime,
    };
    for (const [id, key] of [
      ['019dd1a5-9235-70db-8d57-540400000011', 'a.flag'],
      ['019dd1a5-9235-70db-8d57-540400000012', 'b.flag'],
      ['019dd1a5-9235-70db-8d57-540400000013', 'c.flag'],
    ]) {
      await prisma.db.featureFlag.create({ data: { ...base, id, key } });
    }

    const first = await repository.findAllCursor({ organizationId: ORG_ID, limit: 2 });
    expect(first.items).toHaveLength(2);
    expect(first.hasMore).toBe(true);

    const last = first.items[first.items.length - 1];
    const second = await repository.findAllCursor({
      organizationId: ORG_ID,
      limit: 2,
      startingAfter: { createdAt: last.createdAt, id: last.id },
    });
    expect(second.items).toHaveLength(1);
    expect(second.hasMore).toBe(false);
  });
}, 90_000);
