import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createMigratedTestDatabase,
  DatabaseCleaner,
  type TestDatabase,
} from '@nestjs-fastify-nx/testing';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import { generateId } from '@nestjs-fastify-nx/shared';
import { OutboxRetentionService } from './outbox-retention.service';

const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;
const PROCESSED_RETENTION_MS = 7 * DAY_MS;
const PARKED_RETENTION_MS = 30 * DAY_MS;
const MAX_ATTEMPTS = 10;

interface EventState {
  readonly ageMs: number;
  readonly attempts?: number;
  readonly processedAt?: Date;
  readonly nextAttemptAt?: Date;
  readonly lastError?: string;
}

describe('OutboxRetentionService (integration)', () => {
  let database: TestDatabase;
  let prisma: PrismaService;
  let cleaner: DatabaseCleaner;
  let retention: OutboxRetentionService;

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    process.env['DATABASE_URL'] = database.url;
    prisma = new PrismaService();
    await prisma.onModuleInit();
    cleaner = new DatabaseCleaner(prisma.db);
    retention = new OutboxRetentionService(prisma);
  }, 90_000);

  afterAll(async () => {
    await prisma?.onApplicationShutdown();
    await database?.drop();
  });

  beforeEach(() => cleaner.truncateAll());

  async function seed(aggregateId: string, { ageMs, ...state }: EventState): Promise<string> {
    const id = generateId();
    await prisma.db.outboxEvent.create({
      data: {
        id,
        aggregateId,
        eventType: 'users.registered',
        payload: {},
        createdAt: new Date(Date.now() - ageMs),
        ...state,
      },
    });
    return id;
  }

  async function remaining(): Promise<string[]> {
    const rows = await prisma.db.outboxEvent.findMany({ select: { aggregateId: true } });
    return rows.map(({ aggregateId }) => aggregateId).sort();
  }

  it('deletes processed events past their retention and keeps every undelivered event', async () => {
    const processedAt = new Date();
    await seed('old-processed', { ageMs: PROCESSED_RETENTION_MS + MINUTE_MS, processedAt });
    await seed('recent-processed', { ageMs: PROCESSED_RETENTION_MS - MINUTE_MS, processedAt });
    await seed('old-pending', { ageMs: PROCESSED_RETENTION_MS + MINUTE_MS });

    await expect(retention.purgeProcessed()).resolves.toBe(1);

    expect(await remaining()).toEqual(['old-pending', 'recent-processed']);
  });

  it('drops a parked event past its retention and logs what was lost', async () => {
    const warn = vi.spyOn(retention['logger'], 'warn');
    const parked = { ageMs: PARKED_RETENTION_MS + MINUTE_MS, attempts: MAX_ATTEMPTS };
    const id = await seed('parked', { ...parked, lastError: 'schema drift' });
    await seed('recent-parked', { ...parked, ageMs: PARKED_RETENTION_MS - MINUTE_MS });
    await seed('budget-left', { ...parked, attempts: MAX_ATTEMPTS - 1 });
    await seed('last-attempt-running', {
      ...parked,
      nextAttemptAt: new Date(Date.now() + MINUTE_MS),
    });

    await expect(retention.purgeParked()).resolves.toBe(1);

    expect(await remaining()).toEqual(['budget-left', 'last-attempt-running', 'recent-parked']);
    expect(warn).toHaveBeenCalledWith(
      {
        outboxId: id,
        eventType: 'users.registered',
        attempts: MAX_ATTEMPTS,
        lastError: 'schema drift',
      },
      'Dropping permanently-parked outbox row past its retention window',
    );
  });
}, 90_000);
