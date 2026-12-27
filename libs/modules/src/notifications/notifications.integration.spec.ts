import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { DomainEvent } from '@nestjs-fastify-nx/core';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import { EventBusService } from '@nestjs-fastify-nx/infra/messaging';
import { DOMAIN_EVENTS, generateId } from '@nestjs-fastify-nx/shared';
import { createModuleHarness, type ModuleHarness } from '@nestjs-fastify-nx/testing';
import { CountUnreadNotificationsQuery } from './count-unread-notifications';
import { CreateNotificationCommand } from './create-notification';
import { ListNotificationsQuery, type ListNotificationsFilters } from './list-notifications';
import { MarkAllNotificationsReadCommand } from './mark-all-notifications-read';
import { MarkNotificationReadCommand } from './mark-notification-read';
import { NotificationsMaintenanceModule, NotificationsModule } from './notifications.module';
import { PurgeReadNotificationsCommand } from './purge-read-notifications';

const ORG = generateId();
const OTHER_ORG = generateId();
const USER = generateId();
const OTHER_USER = generateId();
const DAY_MS = 86_400_000;
const RETENTION_DAYS = 90;

type Harness = ModuleHarness<PrismaService>;

async function seedAccounts({ owner }: Harness): Promise<void> {
  await owner.db.orm.public.Organization.createAll([
    { id: ORG, name: 'First', slug: 'first' },
    { id: OTHER_ORG, name: 'Second', slug: 'second' },
  ]);
  await owner.db.orm.public.User.createAll(
    [USER, OTHER_USER].map((id) => ({
      id,
      email: `${id}@test.local`,
      name: 'Member',
      updatedAt: new Date(),
    })),
  );
}

interface StoredNotification {
  readonly organizationId?: string;
  readonly userId?: string;
  readonly createdAt?: Date;
  readonly readAt?: Date;
}

async function seedNotification(
  { owner }: Harness,
  values: StoredNotification = {},
): Promise<string> {
  const { id } = await owner.db.orm.public.Notification.create({
    id: generateId(),
    organizationId: ORG,
    userId: USER,
    type: 'test',
    title: 'Title',
    body: 'Body',
    data: { source: 'seed' },
    ...values,
  });
  return id;
}

describe('notifications', () => {
  let harness: Harness;

  beforeAll(async () => {
    harness = await createModuleHarness({ imports: [NotificationsModule], prisma: PrismaService });
  });

  afterAll(() => harness?.close());

  beforeEach(async () => {
    await harness.reset();
    await seedAccounts(harness);
  });

  const inOrg = <R>(run: () => Promise<R>): Promise<R> => harness.inOrganization(ORG, run);
  const list = (filters: ListNotificationsFilters = {}, limit = 10) =>
    inOrg(() => harness.query(new ListNotificationsQuery(ORG, USER, limit, filters)));
  const markRead = (id: string) =>
    inOrg(() => harness.execute(new MarkNotificationReadCommand(ORG, USER, id)));
  const readAtOf = async (id: string) =>
    (await harness.owner.db.orm.public.Notification.whereUnique({ id }).firstOrThrow()).readAt;

  describe('list', () => {
    it('returns the notifications of the caller in the active organization, newest first', async () => {
      const older = await seedNotification(harness, { createdAt: new Date('2026-03-01') });
      const newer = await seedNotification(harness, { createdAt: new Date('2026-03-02') });
      await seedNotification(harness, { userId: OTHER_USER });
      await seedNotification(harness, { organizationId: OTHER_ORG });

      const page = await list();

      expect(page).toEqual({
        data: [
          expect.objectContaining({ id: newer }),
          {
            id: older,
            type: 'test',
            title: 'Title',
            body: 'Body',
            data: { source: 'seed' },
            readAt: null,
            createdAt: new Date('2026-03-01'),
          },
        ],
        hasMore: false,
        lastCursor: expect.any(String),
      });
    });

    it('continues after the cursor when all notifications have the same time', async () => {
      const createdAt = new Date('2026-03-01');
      const ids = [
        await seedNotification(harness, { createdAt }),
        await seedNotification(harness, { createdAt }),
        await seedNotification(harness, { createdAt }),
      ];

      const first = await list({}, 2);
      const second = await list({ startingAfter: first.lastCursor ?? undefined }, 2);

      expect(first).toMatchObject({ hasMore: true, data: [{ id: ids[2] }, { id: ids[1] }] });
      expect(second).toMatchObject({ hasMore: false, data: [{ id: ids[0] }] });
    });

    it('returns only unread notifications on request', async () => {
      const unread = await seedNotification(harness);
      await seedNotification(harness, { readAt: new Date() });

      expect((await list({ unreadOnly: true })).data).toMatchObject([{ id: unread }]);
      expect((await list()).data).toHaveLength(2);
    });

    it('rejects a malformed cursor', async () => {
      await expect(list({ startingAfter: '###' })).rejects.toMatchObject({ kind: 'malformed' });
    });

    it('refuses a request without an active organization', async () => {
      await expect(harness.query(new ListNotificationsQuery(ORG, USER, 10))).rejects.toMatchObject({
        code: 'organization_context_required',
      });
    });
  });

  it('counts the unread notifications of the caller in the active organization', async () => {
    await seedNotification(harness);
    await seedNotification(harness, { readAt: new Date() });
    await seedNotification(harness, { userId: OTHER_USER });
    await seedNotification(harness, { organizationId: OTHER_ORG });

    const count = await inOrg(() => harness.query(new CountUnreadNotificationsQuery(ORG, USER)));

    expect(count).toEqual({ unread: 1 });
  });

  describe('mark read', () => {
    it('keeps the first read time when the request repeats', async () => {
      const id = await seedNotification(harness);

      await markRead(id);
      const firstReadAt = await readAtOf(id);
      await markRead(id);

      expect(firstReadAt).toBeInstanceOf(Date);
      expect(await readAtOf(id)).toEqual(firstReadAt);
    });

    it.each([
      ['another user', { userId: OTHER_USER }],
      ['another organization', { organizationId: OTHER_ORG }],
    ])('answers not_found for a notification of %s and leaves it unread', async (_, values) => {
      const id = await seedNotification(harness, values);

      await expect(markRead(id)).rejects.toMatchObject({
        kind: 'not_found',
        code: 'notification_not_found',
        violations: [{ path: 'id' }],
      });
      expect(await readAtOf(id)).toBeNull();
    });

    it('marks all notifications of the caller and leaves the others unread', async () => {
      const readBefore = new Date('2026-03-01');
      const alreadyRead = await seedNotification(harness, { readAt: readBefore });
      const own = [await seedNotification(harness), await seedNotification(harness)];
      const others = [
        await seedNotification(harness, { userId: OTHER_USER }),
        await seedNotification(harness, { organizationId: OTHER_ORG }),
      ];

      const result = await inOrg(() =>
        harness.execute(new MarkAllNotificationsReadCommand(ORG, USER)),
      );

      expect(result).toEqual({ marked: 2 });
      expect(await Promise.all(own.map(readAtOf))).not.toContain(null);
      expect(await Promise.all(others.map(readAtOf))).toEqual([null, null]);
      expect(await readAtOf(alreadyRead)).toEqual(readBefore);
    });
  });

  describe('create', () => {
    const create = (values: { id?: string; organizationId?: string } = {}) =>
      inOrg(() =>
        harness.execute(
          new CreateNotificationCommand({
            organizationId: ORG,
            userId: USER,
            type: 'test',
            title: 'Title',
            body: 'Body',
            ...values,
          }),
        ),
      );
    const count = async () =>
      (
        await harness.owner.db.orm.public.Notification.aggregate((rows) => ({
          total: rows.count(),
        }))
      ).total;

    it('writes one row when the same id arrives twice', async () => {
      const id = generateId();

      await create({ id });
      await create({ id });

      expect(await count()).toBe(1);
    });

    it('delivers nothing when the recipient or the organization is gone', async () => {
      await harness.owner.db.orm.public.User.where({ id: USER }).deleteAndCount();
      await create();
      await seedNotification(harness, { userId: OTHER_USER });
      await harness.owner.db.orm.public.Organization.where({ id: ORG }).deleteAndCount();
      await create();

      expect(await count()).toBe(0);
    });

    it('fails when the database refuses the row for another reason', async () => {
      await expect(create({ id: 'not-a-uuid' })).rejects.toMatchObject({ sqlState: '22P02' });
    });

    it('cannot write into another organization', async () => {
      await expect(create({ organizationId: OTHER_ORG })).rejects.toThrow();
      expect(await count()).toBe(0);
    });
  });

  describe('membership events', () => {
    const publish = (values: Partial<DomainEvent>) =>
      harness.module.get(EventBusService, { strict: false }).publish({
        eventId: generateId(),
        eventType: DOMAIN_EVENTS.ORGANIZATIONS_MEMBER_ADDED,
        aggregateId: ORG,
        organizationId: ORG,
        occurredAt: new Date('2026-08-01'),
        payload: { userId: USER, role: 'member' },
        ...values,
      } as DomainEvent);
    const stored = () => harness.owner.db.orm.public.Notification.all();

    it('welcomes a new member once, also when the event arrives twice', async () => {
      const eventId = generateId();

      await publish({ eventId });
      await publish({ eventId });

      expect(await stored()).toEqual([
        {
          id: eventId,
          organizationId: ORG,
          userId: USER,
          type: 'organization.member_added',
          title: 'Welcome to the organization',
          body: 'You were added as a member.',
          data: { role: 'member' },
          readAt: null,
          createdAt: new Date('2026-08-01'),
        },
      ]);
    });

    it('tells a member the new and the previous role', async () => {
      await publish({
        eventType: DOMAIN_EVENTS.ORGANIZATIONS_MEMBER_ROLE_UPDATED,
        payload: { userId: USER, role: 'admin', oldRole: 'member' },
      });

      expect(await stored()).toMatchObject([
        {
          type: 'organization.member_role_updated',
          title: 'Your role changed',
          body: 'Your role is now "admin".',
          data: { role: 'admin', previousRole: 'member' },
          createdAt: new Date('2026-08-01'),
        },
      ]);
    });

    it.each([
      ['a member', { payload: {} }],
      ['an organization', { organizationId: undefined }],
    ])('refuses an event without %s permanently', async (_, values) => {
      await expect(publish(values)).rejects.toMatchObject({
        permanent: true,
        kind: 'malformed',
        violations: [{ path: 'payload' }],
      });
      expect(await stored()).toEqual([]);
    });
  });
});

describe('notifications with a replica that is behind', () => {
  let harness: Harness;

  beforeAll(async () => {
    harness = await createModuleHarness({
      imports: [NotificationsModule],
      prisma: PrismaService,
      replica: 'stale',
    });
    await seedAccounts(harness);
  });

  afterAll(() => harness?.close());

  it('counts unread notifications on the primary', async () => {
    await seedNotification(harness);

    const count = await harness.inOrganization(ORG, () =>
      harness.query(new CountUnreadNotificationsQuery(ORG, USER)),
    );

    expect(count).toEqual({ unread: 1 });
  });
});

describe('notification purge', () => {
  let harness: Harness;

  beforeAll(async () => {
    harness = await createModuleHarness({
      imports: [NotificationsMaintenanceModule],
      prisma: PrismaService,
      role: 'scheduler',
    });
    await seedAccounts(harness);
  });

  afterAll(() => harness?.close());

  it('deletes only read notifications past the retention time', async () => {
    const expired = new Date(Date.now() - RETENTION_DAYS * DAY_MS - 60_000);
    const recent = new Date(Date.now() - RETENTION_DAYS * DAY_MS + 60_000);
    await seedNotification(harness, { createdAt: expired, readAt: expired });
    await seedNotification(harness, {
      organizationId: OTHER_ORG,
      createdAt: expired,
      readAt: expired,
    });
    const kept = [
      await seedNotification(harness, { createdAt: expired }),
      await seedNotification(harness, { createdAt: recent, readAt: recent }),
    ];

    const deleted = await harness.asSystem(() =>
      harness.execute(new PurgeReadNotificationsCommand()),
    );

    expect(deleted).toBe(2);
    const remaining = await harness.owner.db.orm.public.Notification.select('id').all();
    expect(remaining.map(({ id }) => id).sort()).toEqual([...kept].sort());
  });
});
