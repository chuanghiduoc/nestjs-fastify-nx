import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ConfigService } from '@nestjs/config';
import type { Gauge } from '@prometheus-io/client';
import { createMigratedTestDatabase, DatabaseCleaner } from '@nestjs-fastify-nx/testing';
import type { TestDatabase } from '@nestjs-fastify-nx/testing';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import type { EnvConfig } from '../../config/env.validation';
import { MetricsService } from './metrics.service';
import type { MetricsLeaderService } from './metrics-leader.service';
import { OutboxLagCollector } from './outbox-lag.collector';

const MAX_ATTEMPTS = 3;
const MINUTE_MS = 60_000;
const FIVE_MINUTES_S = 300;
const TEN_MINUTES_S = 600;
const CLOCK_SKEW_TOLERANCE_S = 60;

const leader = {
  isLeader: () => true,
  onLeadershipLost: () => undefined,
} as unknown as MetricsLeaderService;

const config = {
  get: () => MAX_ATTEMPTS,
} as unknown as ConfigService<EnvConfig, true>;

async function valueOf(gauge: Gauge): Promise<number | undefined> {
  return (await gauge.get()).values[0]?.value;
}

describe('OutboxLagCollector (integration)', () => {
  let database: TestDatabase;
  let prisma: PrismaService;
  let cleaner: DatabaseCleaner;
  let metrics: MetricsService;
  let collector: OutboxLagCollector;
  let sequence = 0;

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    process.env['DATABASE_URL'] = database.url;

    prisma = new PrismaService();
    await prisma.onModuleInit();
    cleaner = new DatabaseCleaner(prisma.db);
  }, 90_000);

  afterAll(async () => {
    await prisma?.onApplicationShutdown();
    await database?.drop();
  });

  beforeEach(async () => {
    await cleaner.truncateAll();
    metrics = new MetricsService();
    collector = new OutboxLagCollector(prisma, metrics, leader, config);
  });

  async function seedEvent(event: {
    ageMinutes: number;
    attempts: number;
    processed?: boolean;
  }): Promise<void> {
    sequence += 1;
    await prisma.db.outboxEvent.create({
      data: {
        id: `019dd1a5-9235-70db-8d57-5406${String(sequence).padStart(8, '0')}`,
        organizationId: null,
        eventType: 'users.registered',
        aggregateId: '019dd1a5-9235-70db-8d57-540600000000',
        payload: {
          schemaVersion: 1,
          eventId: `event-${sequence}`,
          occurredAt: '2026-01-01T00:00:00.000Z',
          payload: {},
        },
        attempts: event.attempts,
        createdAt: new Date(Date.now() - event.ageMinutes * MINUTE_MS),
        processedAt: event.processed ? new Date() : null,
      },
    });
  }

  it('measures lag from the oldest row the relay can still deliver, not from a parked one', async () => {
    await seedEvent({ ageMinutes: 120, attempts: MAX_ATTEMPTS });
    await seedEvent({ ageMinutes: 5, attempts: 0 });

    await collector.collect();

    const lag = await valueOf(metrics.outboxLagSeconds);
    expect(lag).toBeGreaterThan(FIVE_MINUTES_S - CLOCK_SKEW_TOLERANCE_S);
    expect(lag).toBeLessThan(FIVE_MINUTES_S + CLOCK_SKEW_TOLERANCE_S);
    expect(await valueOf(metrics.outboxParkedEvents)).toBe(1);
  });

  it('reports no lag when every undelivered row is parked', async () => {
    await seedEvent({ ageMinutes: 120, attempts: MAX_ATTEMPTS });
    await seedEvent({ ageMinutes: 90, attempts: MAX_ATTEMPTS + 1 });
    await seedEvent({ ageMinutes: 60, attempts: 1, processed: true });

    await collector.collect();

    expect(await valueOf(metrics.outboxLagSeconds)).toBe(0);
    expect(await valueOf(metrics.outboxParkedEvents)).toBe(2);
  });

  it('counts a row on its last attempt as lag, not as parked', async () => {
    await seedEvent({ ageMinutes: 10, attempts: MAX_ATTEMPTS - 1 });

    await collector.collect();

    expect(await valueOf(metrics.outboxLagSeconds)).toBeGreaterThan(
      TEN_MINUTES_S - CLOCK_SKEW_TOLERANCE_S,
    );
    expect(await valueOf(metrics.outboxParkedEvents)).toBe(0);
  });
}, 90_000);
