import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { createMigratedTestDatabase, DatabaseCleaner } from '@nestjs-fastify-nx/testing';
import type { TestDatabase } from '@nestjs-fastify-nx/testing';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import type { DomainEvent } from '@nestjs-fastify-nx/core';
import { generateId } from '@nestjs-fastify-nx/shared';
import { OutboxPublisher } from './outbox-publisher.service';
import { OutboxRelayService } from './outbox-relay.service';
import { EventBusService } from './event-bus.service';
import { OUTBOX_SCHEMA_VERSION } from './outbox-schema-version';

const EVENT_ID = '019dd1a5-9235-70db-8d57-540500000001';
const MAX_ATTEMPTS = 10;

function versionSkewError(rowVersion: number): string {
  return `Unsupported outbox schemaVersion=${rowVersion} (relay supports up to ${rowVersion - 1}) — producer/consumer deploy skew`;
}

describe('Outbox relay and publisher (integration)', () => {
  let database: TestDatabase;
  let prisma: PrismaService;
  let cleaner: DatabaseCleaner;
  let relay: OutboxRelayService;
  let publisher: OutboxPublisher;
  let bus: EventBusService & { publish: ReturnType<typeof vi.fn> };

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    const dbUrl = database.url;
    process.env['DATABASE_URL'] = dbUrl;

    prisma = new PrismaService();
    await prisma.onModuleInit();
    cleaner = new DatabaseCleaner(database.url);

    bus = { publish: vi.fn() } as unknown as typeof bus;
    relay = new OutboxRelayService(prisma, bus);
    publisher = new OutboxPublisher(prisma);
  }, 90_000);

  afterAll(async () => {
    await prisma?.onApplicationShutdown();
    await database?.drop();
  });

  beforeEach(async () => {
    await cleaner.truncateAll();
    bus.publish.mockReset();
  });

  async function seedEvent(
    id: string,
    overrides: {
      attempts?: number;
      nextAttemptAt?: Date | null;
      eventId?: string;
      lastError?: string;
      schemaVersion?: number;
    } = {},
  ): Promise<void> {
    await prisma.db.orm.public.OutboxEvent.create({
      id,
      organizationId: null,
      eventType: 'users.registered',
      aggregateId: '019dd1a5-9235-70db-8d57-540500000010',
      payload: {
        schemaVersion: overrides.schemaVersion ?? 1,
        eventId: overrides.eventId ?? EVENT_ID,
        occurredAt: '2026-01-01T00:00:00.000Z',
        payload: { email: 'user@example.com' },
      },
      attempts: overrides.attempts ?? 0,
      nextAttemptAt: overrides.nextAttemptAt ?? null,
      lastError: overrides.lastError ?? null,
    });
  }

  it('claims, publishes and marks a row processed', async () => {
    await seedEvent('019dd1a5-9235-70db-8d57-540500000011');

    expect(await relay.tick()).toBe(1);

    const row = await prisma.db.orm.public.OutboxEvent.where({
      id: '019dd1a5-9235-70db-8d57-540500000011',
    }).firstOrThrow();
    expect(row.processedAt).not.toBeNull();
    expect(row.attempts).toBe(1);
    expect(bus.publish).toHaveBeenCalledTimes(1);
  });

  it('publishes the events of one aggregate in creation order', async () => {
    const ids = [3, 1, 4, 2, 5].map((n) => `019dd1a5-9235-70db-8d57-54050000010${n}`);
    for (const [position, id] of ids.entries()) {
      await seedEvent(id, { eventId: id });
      await prisma.db.orm.public.OutboxEvent.where({ id }).updateFirst({
        createdAt: new Date(Date.UTC(2026, 0, 1, 0, ids.length - position)),
      });
    }

    await relay.tick();

    const published = bus.publish.mock.calls.map(
      ([event]) => (event as { eventId: string }).eventId,
    );
    expect(published).toEqual([...ids].reverse());
  });

  it('does not claim a row until its backoff window expires', async () => {
    const id = '019dd1a5-9235-70db-8d57-540500000012';
    await seedEvent(id, { nextAttemptAt: new Date(Date.now() + 60_000) });

    expect(await relay.tick()).toBe(0);
    expect(bus.publish).not.toHaveBeenCalled();
  });

  it('does not claim a row that exhausted its attempts', async () => {
    const id = '019dd1a5-9235-70db-8d57-540500000013';
    await seedEvent(id, { attempts: 10 });

    expect(await relay.tick()).toBe(0);
    expect(bus.publish).not.toHaveBeenCalled();
  });

  it('stamps a future retry and records lastError when the listener fails', async () => {
    const id = '019dd1a5-9235-70db-8d57-540500000014';
    await seedEvent(id);
    bus.publish.mockRejectedValueOnce(new Error('listener exploded'));

    expect(await relay.tick()).toBe(0);

    const row = await prisma.db.orm.public.OutboxEvent.where({ id }).firstOrThrow();
    expect(row.processedAt).toBeNull();
    expect(row.attempts).toBe(1);
    expect(row.lastError).toBe('Error');
    expect(row.nextAttemptAt?.getTime() ?? 0).toBeGreaterThan(Date.now());
  });

  describe('rows an older relay parked for a schema-version skew', () => {
    const readable = '019dd1a5-9235-70db-8d57-540500000031';
    const tooNew = '019dd1a5-9235-70db-8d57-540500000032';
    const poison = '019dd1a5-9235-70db-8d57-540500000033';
    const backoffStampedByTheParkingClaim = new Date(Date.now() + 60_000);

    beforeEach(async () => {
      await seedEvent(readable, {
        eventId: readable,
        attempts: MAX_ATTEMPTS,
        lastError: versionSkewError(OUTBOX_SCHEMA_VERSION),
        nextAttemptAt: backoffStampedByTheParkingClaim,
      });
      await seedEvent(tooNew, {
        eventId: tooNew,
        schemaVersion: OUTBOX_SCHEMA_VERSION + 1,
        attempts: MAX_ATTEMPTS,
        lastError: versionSkewError(OUTBOX_SCHEMA_VERSION + 1),
      });
      await seedEvent(poison, {
        eventId: poison,
        attempts: MAX_ATTEMPTS,
        lastError: 'business_rule_violation: Invalid domain event',
      });
    });

    it('are delivered by the relay that takes the lease, not by a follower', async () => {
      let leader = false;
      const takingOver = new OutboxRelayService(prisma, bus, { isLeader: () => leader });

      expect(await takingOver.tick()).toBe(0);
      const stillParked = await prisma.db.orm.public.OutboxEvent.where({
        id: readable,
      }).firstOrThrow();
      expect(stillParked.attempts).toBe(MAX_ATTEMPTS);

      leader = true;
      expect(await takingOver.tick()).toBe(1);

      const delivered = await prisma.db.orm.public.OutboxEvent.where({
        id: readable,
      }).firstOrThrow();
      expect(delivered.processedAt).not.toBeNull();
      expect(delivered.attempts).toBe(1);
      expect(bus.publish).toHaveBeenCalledTimes(1);
      expect(bus.publish).toHaveBeenCalledWith(expect.objectContaining({ eventId: readable }));
    });

    it('are delivered once when two relays both believe they hold the lease', async () => {
      const first = new OutboxRelayService(prisma, bus);
      const second = new OutboxRelayService(prisma, bus);

      const [byFirst, bySecond] = await Promise.all([first.tick(), second.tick()]);

      expect(byFirst + bySecond).toBe(1);
      expect(bus.publish).toHaveBeenCalledTimes(1);
      const delivered = await prisma.db.orm.public.OutboxEvent.where({
        id: readable,
      }).firstOrThrow();
      expect(delivered.processedAt).not.toBeNull();
      expect(delivered.attempts).toBe(1);
    });

    it('are never claimed again while the envelope is newer than the leading relay reads', async () => {
      await new OutboxRelayService(prisma, bus).tick();

      const row = await prisma.db.orm.public.OutboxEvent.where({ id: tooNew }).firstOrThrow();
      expect(row.processedAt).toBeNull();
      expect(row.attempts).toBe(MAX_ATTEMPTS);
      expect(row.nextAttemptAt).toBeNull();
    });

    it('are left out of the manual-intervention warning while a newer relay can still deliver them', async () => {
      const relayWithWarnings = new OutboxRelayService(prisma, bus);
      const warn = vi.spyOn(
        (relayWithWarnings as unknown as { logger: { warn: (message: string) => void } }).logger,
        'warn',
      );

      await relayWithWarnings.tick();

      expect(warn).toHaveBeenCalledWith(expect.stringContaining('Outbox has 1 permanently-stuck'));
    });

    it('do not bring rows parked for any other reason back with them', async () => {
      await new OutboxRelayService(prisma, bus).tick();

      const row = await prisma.db.orm.public.OutboxEvent.where({ id: poison }).firstOrThrow();
      expect(row.processedAt).toBeNull();
      expect(row.attempts).toBe(MAX_ATTEMPTS);
      expect(row.nextAttemptAt).toBeNull();
    });
  });

  it('delivers an event parked without a listener once a relay that has one leads', async () => {
    const eventId = '019dd1a5-9235-70db-8d57-540500000071';
    await seedEvent(eventId, { attempts: MAX_ATTEMPTS - 1 });
    await new OutboxRelayService(prisma, new EventBusService(new EventEmitter2(), prisma)).tick();
    const parked = await prisma.db.orm.public.OutboxEvent.where({ id: eventId }).firstOrThrow();
    const emitter = new EventEmitter2();
    const listener = vi.fn();
    emitter.on('users.registered', listener);

    await new OutboxRelayService(prisma, new EventBusService(emitter, prisma)).tick();

    expect(parked).toMatchObject({
      attempts: MAX_ATTEMPTS,
      lastError: 'No listener registered for domain event "users.registered"',
    });
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('delivers each event once when several relays claim at the same time', async () => {
    const eventIds = Array.from({ length: 200 }, () => generateId());
    await Promise.all(eventIds.map((id) => seedEvent(id, { eventId: id })));
    const relays = Array.from({ length: 4 }, () => new OutboxRelayService(prisma, bus));

    await Promise.all(relays.map((relay) => relay.tick()));

    const delivered = bus.publish.mock.calls.map(([event]) => (event as DomainEvent).eventId);
    expect(delivered.sort()).toEqual(eventIds.sort());
  });

  it('drains more pending rows than one batch in a single tick', async () => {
    const pendingIds = ['1', '2', '3', '4', '5'].map(
      (n) => `019dd1a5-9235-70db-8d57-54050000002${n}`,
    );
    for (const id of pendingIds) await seedEvent(id, { eventId: id });
    process.env['OUTBOX_BATCH_SIZE'] = '2';
    try {
      const smallBatchRelay = new OutboxRelayService(prisma, bus);

      expect(await smallBatchRelay.tick()).toBe(pendingIds.length);
    } finally {
      delete process.env['OUTBOX_BATCH_SIZE'];
    }

    expect(
      (
        await prisma.db.orm.public.OutboxEvent.where({ processedAt: null }).aggregate((rows) => ({
          total: rows.count(),
        }))
      ).total,
    ).toBe(0);
    expect(bus.publish).toHaveBeenCalledTimes(pendingIds.length);
  });

  it('writes the outbox row atomically with the caller transaction', async () => {
    const event: DomainEvent = {
      eventId: EVENT_ID,
      eventType: 'feature_flags.created',
      aggregateId: '019dd1a5-9235-70db-8d57-540500000015',
      occurredAt: new Date('2026-01-01T00:00:00.000Z'),
      organizationId: '019dd1a5-9235-70db-8d57-540500000016',
      payload: { userId: '019dd1a5-9235-70db-8d57-540500000017' },
    };

    await expect(
      prisma.transaction(async () => {
        await publisher.publish(event);
        throw new Error('rollback');
      }),
    ).rejects.toThrow('rollback');

    expect(
      (await prisma.db.orm.public.OutboxEvent.aggregate((rows) => ({ total: rows.count() }))).total,
    ).toBe(0);
  });
}, 90_000);
