import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { DomainEvent } from '@nestjs-fastify-nx/core';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import { EventBusService } from '@nestjs-fastify-nx/infra/messaging';
import { DOMAIN_EVENTS, generateId } from '@nestjs-fastify-nx/shared';
import { createModuleHarness, type ModuleHarness } from '@nestjs-fastify-nx/testing';
import { EnsureAuditLogPartitionsCommand } from './application/commands/ensure-audit-log-partitions';
import { PurgeAuditLogPartitionsCommand } from './application/commands/purge-audit-log-partitions';
import {
  ListAuditLogsCursorQuery,
  type ListAuditLogsCursorFilters,
} from './application/queries/list-audit-logs-cursor';
import { AuditLogListenersModule } from './audit-log-listeners.module';
import { AuditLogMaintenanceModule } from './audit-log-maintenance.module';
import { AuditLogModule } from './audit-log.module';

const ORG = generateId();
const OTHER_ORG = generateId();
const ACTOR = generateId();
const RESOURCE = generateId();
const MINUTE_MS = 60_000;
const NOW = new Date();
const MONTH_START = Date.UTC(NOW.getUTCFullYear(), NOW.getUTCMonth(), 1);

type Harness = ModuleHarness<PrismaService>;

const minute = (offset: number) => new Date(MONTH_START + offset * MINUTE_MS);

describe('audit log records', () => {
  let harness: Harness;

  beforeAll(async () => {
    harness = await createModuleHarness({
      imports: [AuditLogListenersModule],
      prisma: PrismaService,
      role: 'scheduler',
    });
  });

  afterAll(() => harness?.close());

  beforeEach(() => harness.reset());

  const event = (values: Partial<DomainEvent>): DomainEvent => ({
    eventId: generateId(),
    eventType: DOMAIN_EVENTS.FEATURE_FLAGS_UPDATED,
    aggregateId: RESOURCE,
    organizationId: ORG,
    occurredAt: minute(1),
    payload: { userId: ACTOR },
    ...values,
  });
  const deliver = (delivered: DomainEvent) =>
    harness.module.get(EventBusService, { strict: false }).publish(delivered);
  const records = () => harness.owner.db.orm.public.AuditLog.all();

  it('keep the origin of an event of a user that has no organization', async () => {
    const registered = event({
      eventType: DOMAIN_EVENTS.USERS_REGISTERED,
      aggregateId: ACTOR,
      organizationId: null,
      payload: { email: 'a@example.com', ip: '203.0.113.5', userAgent: 'curl/8' },
    });

    await deliver(registered);

    expect(await records()).toEqual([
      {
        id: registered.eventId,
        organizationId: null,
        userId: ACTOR,
        action: 'users.registered',
        resource: 'user',
        metadata: { email: 'a@example.com', eventId: registered.eventId },
        ipAddress: '203.0.113.5',
        userAgent: 'curl/8',
        createdAt: minute(1),
      },
    ]);
  });

  it('have no origin when the event of the user has none', async () => {
    await deliver(
      event({
        eventType: DOMAIN_EVENTS.USERS_LOGGED_OUT,
        aggregateId: ACTOR,
        payload: { ip: 7, userAgent: 7 },
      }),
    );

    expect(await records()).toMatchObject([{ userId: ACTOR, ipAddress: null, userAgent: null }]);
  });

  it('name the admin and the user of a ban', async () => {
    const banned = event({
      eventType: DOMAIN_EVENTS.USERS_BANNED,
      organizationId: null,
      payload: { actorId: ACTOR },
    });

    await deliver(banned);

    expect(await records()).toMatchObject([{ userId: ACTOR, resource: 'user' }]);
    expect((await records())[0].metadata).toEqual({
      resourceId: RESOURCE,
      eventId: banned.eventId,
    });
  });

  it('name the actor and the affected member of an organization', async () => {
    const member = generateId();
    const removed = event({
      eventType: DOMAIN_EVENTS.ORGANIZATIONS_MEMBER_REMOVED,
      aggregateId: ORG,
      payload: { userId: member, role: 'member', actorId: ACTOR },
    });

    await deliver(removed);

    expect(await records()).toMatchObject([{ userId: ACTOR, resource: 'organization' }]);
    expect((await records())[0].metadata).toEqual({
      role: 'member',
      memberUserId: member,
      eventId: removed.eventId,
      organizationId: ORG,
    });
  });

  it('name the affected member and no actor when the event has none', async () => {
    const added = event({
      eventType: DOMAIN_EVENTS.ORGANIZATIONS_MEMBER_ADDED,
      aggregateId: ORG,
      payload: { userId: ACTOR, role: 'owner' },
    });

    await deliver(added);

    expect(await records()).toMatchObject([
      {
        organizationId: ORG,
        userId: null,
        resource: 'organization',
        ipAddress: null,
        userAgent: null,
      },
    ]);
    expect((await records())[0].metadata).toEqual({
      role: 'owner',
      memberUserId: ACTOR,
      eventId: added.eventId,
      organizationId: ORG,
    });
  });

  it('belong to the deleted organization that the event names', async () => {
    const deleted = event({
      eventType: DOMAIN_EVENTS.ORGANIZATIONS_DELETED,
      aggregateId: ORG,
      organizationId: null,
      payload: { name: 'Acme', userId: 7 },
    });

    await deliver(deleted);

    expect(await records()).toMatchObject([{ organizationId: ORG, userId: null }]);
    expect((await records())[0].metadata).toEqual({
      name: 'Acme',
      eventId: deleted.eventId,
      organizationId: ORG,
    });
  });

  it.each([
    [DOMAIN_EVENTS.FEATURE_FLAGS_UPDATED, 'feature_flag'],
    [DOMAIN_EVENTS.API_KEYS_ISSUED, 'api_key'],
    [DOMAIN_EVENTS.TERMS_PUBLISHED, 'term'],
    [DOMAIN_EVENTS.FILES_DELETED, 'file'],
  ])('name the actor and the resource of %s', async (eventType, resource) => {
    const changed = event({ eventType, payload: { userId: ACTOR, name: 'x', expiresAt: null } });

    await deliver(changed);

    expect(await records()).toMatchObject([
      { organizationId: ORG, userId: ACTOR, action: eventType, resource, ipAddress: null },
    ]);
    expect((await records())[0].metadata).toEqual({
      name: 'x',
      expiresAt: null,
      eventId: changed.eventId,
      resourceId: RESOURCE,
    });
  });

  it('exist one time when an event is delivered again', async () => {
    const repeated = event({});

    await deliver(repeated);
    await deliver(repeated);

    expect(await records()).toMatchObject([{ id: repeated.eventId }]);
  });

  it('are refused permanently for an actor that is not a user id', async () => {
    await expect(deliver(event({ payload: { userId: 'not-a-uuid' } }))).rejects.toMatchObject({
      kind: 'malformed',
      permanent: true,
      violations: [{ path: 'payload' }],
    });
    expect(await records()).toEqual([]);
  });
});

describe('audit log list', () => {
  let harness: Harness;

  beforeAll(async () => {
    harness = await createModuleHarness({ imports: [AuditLogModule], prisma: PrismaService });
  });

  afterAll(() => harness?.close());

  beforeEach(() => harness.reset());

  interface StoredRecord {
    readonly organizationId?: string;
    readonly userId?: string;
    readonly action?: string;
    readonly resource?: string;
    readonly metadata?: string;
  }

  async function seedRecord(createdAt: Date, values: StoredRecord = {}): Promise<string> {
    const id = generateId();
    await harness.owner.db.orm.public.AuditLog.create({
      id,
      organizationId: ORG,
      userId: ACTOR,
      action: 'users.registered',
      resource: 'user',
      metadata: { source: 'seed' },
      ipAddress: '203.0.113.5',
      userAgent: 'curl/8',
      createdAt,
      ...values,
    });
    return id;
  }

  const list = (filters: ListAuditLogsCursorFilters = {}, limit = 10) =>
    harness.inOrganization(ORG, () =>
      harness.query(new ListAuditLogsCursorQuery(ORG, limit, filters)),
    );
  const idsOf = async (filters: ListAuditLogsCursorFilters) =>
    (await list(filters)).data.map(({ id }) => id);

  it('returns the records of the organization, newest first', async () => {
    const older = await seedRecord(minute(0));
    const newer = await seedRecord(minute(1));
    await seedRecord(minute(2), { organizationId: OTHER_ORG });

    expect(await list()).toEqual({
      data: [
        {
          id: newer,
          organizationId: ORG,
          userId: ACTOR,
          action: 'users.registered',
          resource: 'user',
          metadata: { source: 'seed' },
          ipAddress: '203.0.113.5',
          userAgent: 'curl/8',
          createdAt: minute(1),
        },
        expect.objectContaining({ id: older }),
      ],
      hasMore: false,
      lastCursor: expect.any(String),
    });
  });

  it('continues after the cursor when all records have the same time', async () => {
    const ids = [
      await seedRecord(minute(0)),
      await seedRecord(minute(0)),
      await seedRecord(minute(0)),
    ];

    const first = await list({}, 2);
    const second = await list({ startingAfter: first.lastCursor ?? undefined }, 2);

    expect(first).toMatchObject({ hasMore: true, data: [{ id: ids[2] }, { id: ids[1] }] });
    expect(second).toMatchObject({ hasMore: false, data: [{ id: ids[0] }] });
  });

  it('filters by action, resource, user and an inclusive time range', async () => {
    const first = await seedRecord(minute(0), { userId: generateId() });
    const second = await seedRecord(minute(1), { action: 'users.logged_in' });
    const third = await seedRecord(minute(2), { resource: 'organization' });

    expect(await idsOf({ action: 'users.logged_in' })).toEqual([second]);
    expect(await idsOf({ resource: 'organization' })).toEqual([third]);
    expect(await idsOf({ userId: ACTOR })).toEqual([third, second]);
    expect(await idsOf({ occurredFrom: minute(1) })).toEqual([third, second]);
    expect(await idsOf({ occurredUntil: minute(1) })).toEqual([second, first]);
    expect(await idsOf({ occurredFrom: minute(1), occurredUntil: minute(1) })).toEqual([second]);
  });

  it('refuses a time range that ends before it starts', async () => {
    await expect(list({ occurredFrom: minute(1), occurredUntil: minute(0) })).rejects.toMatchObject(
      {
        kind: 'validation',
        violations: [{ path: 'occurredFrom', code: 'range_out_of_order' }],
      },
    );
  });

  it('rejects a malformed cursor', async () => {
    await expect(list({ startingAfter: 'bad!' })).rejects.toMatchObject({ kind: 'malformed' });
  });

  it('returns empty metadata when the column does not hold an object', async () => {
    await seedRecord(minute(0), { metadata: 'not-an-object' });

    expect((await list()).data).toMatchObject([{ metadata: {} }]);
  });
});

describe('audit log partitions', () => {
  let harness: Harness;

  beforeAll(async () => {
    harness = await createModuleHarness({
      imports: [AuditLogMaintenanceModule],
      prisma: PrismaService,
      role: 'scheduler',
    });
  });

  afterAll(() => harness?.close());

  const partitionOf = (monthsAhead: number) => {
    const month = new Date(Date.UTC(NOW.getUTCFullYear(), NOW.getUTCMonth() + monthsAhead, 1));
    return `audit_logs_${month.toISOString().slice(0, 7).replace('-', '_')}`;
  };
  const createPartition = (monthsAhead: number) => {
    const month = new Date(Date.UTC(NOW.getUTCFullYear(), NOW.getUTCMonth() + monthsAhead, 1));
    return harness.sql('SELECT ensure_audit_log_partition($1)', [month]);
  };
  const partitions = async () => {
    const rows = await harness.sql<{ name: string }>(`
      SELECT child.relname::text AS name
        FROM pg_inherits
        JOIN pg_class child ON child.oid = pg_inherits.inhrelid
       WHERE pg_inherits.inhparent = 'public.audit_logs'::regclass`);
    return rows.map(({ name }) => name).sort();
  };

  it('exist for the current month and the next two months', async () => {
    for (const name of [partitionOf(0), partitionOf(1), partitionOf(2)]) {
      await harness.sql(`DROP TABLE IF EXISTS "${name}"`);
    }

    await harness.asSystem(() => harness.execute(new EnsureAuditLogPartitionsCommand()));

    expect(await partitions()).toEqual([-1, 0, 1, 2].map(partitionOf).sort());
  });

  it('are removed after twelve months, the current month included', async () => {
    await createPartition(-12);
    await createPartition(-11);
    const before = await partitions();

    const dropped = await harness.asSystem(() =>
      harness.execute(new PurgeAuditLogPartitionsCommand()),
    );

    expect(dropped).toBe(1);
    expect(await partitions()).toEqual(before.filter((name) => name !== partitionOf(-12)));
  });
});
