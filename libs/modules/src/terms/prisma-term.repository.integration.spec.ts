import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { createMigratedTestDatabase, DatabaseCleaner } from '@nestjs-fastify-nx/testing';
import type { TestDatabase } from '@nestjs-fastify-nx/testing';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import { isDomainException } from '@nestjs-fastify-nx/core';
import { ERROR_CODES } from '@nestjs-fastify-nx/contracts';
import { generateId } from '@nestjs-fastify-nx/shared';
import { Term, TERM_TYPE } from './term.entity';
import { PrismaTermRepository } from './prisma-term.repository';

const USER_ID = '019dd1a5-9235-70db-8d57-540300000001';
const LOCK_WAIT_MS = 10_000;

describe('PrismaTermRepository (integration)', () => {
  let database: TestDatabase;
  let prisma: PrismaService;
  let repository: PrismaTermRepository;
  let cleaner: DatabaseCleaner;

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    const dbUrl = database.url;
    process.env['DATABASE_URL'] = dbUrl;

    prisma = new PrismaService();
    await prisma.onModuleInit();
    repository = new PrismaTermRepository(prisma);
    cleaner = new DatabaseCleaner(prisma.db);
  }, 90_000);

  afterAll(async () => {
    await prisma?.onApplicationShutdown();
    await database?.drop();
  });

  beforeEach(async () => {
    await cleaner.truncateAll();
    await prisma.db.user.create({
      data: { id: USER_ID, email: 'terms@test.com', name: 'Terms', updatedAt: new Date() },
    });
  });

  async function countWaitingForLock(): Promise<number> {
    const [row] = await prisma.db.$queryRaw<{ waiting: number }[]>`
      SELECT count(*)::int AS waiting
        FROM pg_stat_activity
       WHERE datname = current_database()
         AND wait_event_type = 'Lock'`;
    return row?.waiting ?? 0;
  }

  it('publishes exactly once per version (compare-and-set)', async () => {
    const term = Term.create({
      id: '019dd1a5-9235-70db-8d57-54030000000a',
      type: TERM_TYPE.TERMS_OF_SERVICE,
      version: 'v1',
      content: 'body',
    });
    await repository.create(term);

    expect(await repository.publish(term.id, new Date('2026-01-01T00:00:00.000Z'))).toBe(true);
    expect(await repository.publish(term.id, new Date('2026-02-01T00:00:00.000Z'))).toBe(false);

    const stored = await repository.findById(term.id);
    expect(stored?.publishedAt?.toISOString()).toBe('2026-01-01T00:00:00.000Z');
  });

  it('finds a draft until it is published', async () => {
    const term = Term.create({
      id: '019dd1a5-9235-70db-8d57-540300000010',
      type: TERM_TYPE.TERMS_OF_SERVICE,
      version: 'v-draft',
      content: 'body',
    });
    await repository.create(term);
    const page = { limit: 10 };
    expect((await repository.findDrafts(page)).items.map((draft) => draft.id)).toEqual([term.id]);

    await repository.publish(term.id, new Date());
    expect(await repository.findDrafts(page)).toEqual({ items: [], hasMore: false });
  });

  it('resolves the latest published version deterministically on the id tiebreaker', async () => {
    const publishedAt = new Date('2026-04-01T00:00:00.000Z');
    const older = Term.create({
      id: '019dd1a5-9235-70db-8d57-54030000000b',
      type: TERM_TYPE.COOKIE_POLICY,
      version: 'v1',
      content: 'a',
    });
    const newer = Term.create({
      id: '019dd1a5-9235-70db-8d57-54030000000c',
      type: TERM_TYPE.COOKIE_POLICY,
      version: 'v2',
      content: 'b',
    });
    await repository.create(older);
    await repository.create(newer);
    await repository.publish(older.id, publishedAt);
    await repository.publish(newer.id, publishedAt);

    const latest = await repository.findLatestPublished(TERM_TYPE.COOKIE_POLICY);

    expect(latest?.version).toBe('v2');
  });

  it('keeps the first acceptance timestamp on a repeated acceptance', async () => {
    const term = Term.create({
      id: '019dd1a5-9235-70db-8d57-54030000000d',
      type: TERM_TYPE.TERMS_OF_SERVICE,
      version: 'v1',
      content: 'body',
    });
    await repository.create(term);
    const first = new Date('2026-05-01T00:00:00.000Z');

    await repository.recordAcceptance({
      termId: term.id,
      userId: USER_ID,
      acceptedAt: first,
      ipAddress: '203.0.113.9',
    });
    await repository.recordAcceptance({
      termId: term.id,
      userId: USER_ID,
      acceptedAt: new Date('2026-06-01T00:00:00.000Z'),
      ipAddress: '203.0.113.10',
    });

    const acceptances = await repository.findAcceptances(USER_ID);
    expect(acceptances).toHaveLength(1);
    expect(acceptances[0].acceptedAt.toISOString()).toBe('2026-05-01T00:00:00.000Z');
  });

  it('accepts a term that a request at the same time has just accepted', async () => {
    const term = Term.create({
      id: generateId(),
      type: TERM_TYPE.TERMS_OF_SERVICE,
      version: 'v1',
      content: 'body',
    });
    await repository.create(term);
    const acceptance = { termId: term.id, userId: USER_ID, ipAddress: null };
    const first = new Date('2026-05-01T00:00:00.000Z');

    const { second } = await prisma.db.$transaction(async (tx) => {
      await tx.termAcceptance.create({ data: { ...acceptance, acceptedAt: first } });
      const outcome = repository.recordAcceptance({ ...acceptance, acceptedAt: new Date() });
      const settled = Promise.allSettled([outcome]);
      await vi.waitFor(async () => expect(await countWaitingForLock()).toBe(1), LOCK_WAIT_MS);
      return { second: settled };
    });

    expect(await second).toMatchObject([{ status: 'fulfilled' }]);
    expect(await repository.findAcceptances(USER_ID)).toMatchObject([{ acceptedAt: first }]);
  });

  it('lists only published terms', async () => {
    const published = Term.create({
      id: '019dd1a5-9235-70db-8d57-54030000000e',
      type: TERM_TYPE.TERMS_OF_SERVICE,
      version: 'v1',
      content: 'a',
    });
    const draft = Term.create({
      id: '019dd1a5-9235-70db-8d57-54030000000f',
      type: TERM_TYPE.COOKIE_POLICY,
      version: 'v1',
      content: 'b',
    });
    await repository.create(published);
    await repository.create(draft);
    await repository.publish(published.id, new Date());

    const result = await repository.findPublished({ limit: 10 });

    expect(result.items.map((term) => term.id)).toEqual([published.id]);
  });

  it('pages through published terms that share one publication time without a gap', async () => {
    const publishedAt = new Date('2026-04-01T00:00:00.000Z');
    const ids = ['v1', 'v2', 'v3'].map(() => generateId());
    for (const [index, id] of ids.entries()) {
      const type = TERM_TYPE.TERMS_OF_SERVICE;
      await repository.create(Term.create({ id, type, version: `v${index}`, content: 'body' }));
      await repository.publish(id, publishedAt);
    }

    const first = await repository.findPublished({ limit: 2 });
    const startingAfter = { createdAt: publishedAt, id: first.items[1].id };
    const second = await repository.findPublished({ limit: 2, startingAfter });

    expect([first.hasMore, second.hasMore]).toEqual([true, false]);
    expect([...first.items, ...second.items].map(({ id }) => id).sort()).toEqual([...ids].sort());
  });

  it('survives the account being deleted (SetNull keeps the acceptance)', async () => {
    const term = Term.create({
      id: '019dd1a5-9235-70db-8d57-540300000010',
      type: TERM_TYPE.TERMS_OF_SERVICE,
      version: 'v1',
      content: 'body',
    });
    await repository.create(term);
    await repository.recordAcceptance({
      termId: term.id,
      userId: USER_ID,
      acceptedAt: new Date(),
      ipAddress: null,
    });

    await prisma.db.user.delete({ where: { id: USER_ID } });

    const row = await prisma.db.termAcceptance.findFirstOrThrow({ where: { termId: term.id } });
    expect(row.userId).toBeNull();
  });

  it('maps a duplicate type+version to TERM_VERSION_TAKEN', async () => {
    const term = Term.create({
      id: '019dd1a5-9235-70db-8d57-540300000011',
      type: TERM_TYPE.TERMS_OF_SERVICE,
      version: 'v1',
      content: 'body',
    });
    await repository.create(term);
    const duplicate = Term.create({
      id: '019dd1a5-9235-70db-8d57-540300000012',
      type: TERM_TYPE.TERMS_OF_SERVICE,
      version: 'v1',
      content: 'other body',
    });

    try {
      await repository.create(duplicate);
      expect.unreachable('expected a duplicate type+version to be rejected');
    } catch (err) {
      expect(isDomainException(err)).toBe(true);
      if (isDomainException(err)) {
        expect(err.kind).toBe('conflict');
        expect(err.code).toBe(ERROR_CODES.TERM_VERSION_TAKEN);
      }
    }
  });
}, 90_000);
