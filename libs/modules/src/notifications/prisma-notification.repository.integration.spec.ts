import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import {
  createMigratedTestDatabase,
  DatabaseCleaner,
  systemScoped,
} from '@nestjs-fastify-nx/testing';
import type { TestDatabase } from '@nestjs-fastify-nx/testing';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import { generateId } from '@nestjs-fastify-nx/shared';
import { Notification } from './notification.entity';
import { PrismaNotificationRepository } from './prisma-notification.repository';

const ORG_ID = '019dd1a5-9235-70db-8d57-540200000001';
const OTHER_ORG_ID = '019dd1a5-9235-70db-8d57-540200000002';
const USER_ID = '019dd1a5-9235-70db-8d57-540200000003';
const OTHER_USER_ID = '019dd1a5-9235-70db-8d57-540200000004';

function notification(id: string, userId: string, overrides: { organizationId?: string } = {}) {
  return Notification.create({
    id,
    organizationId: overrides.organizationId ?? ORG_ID,
    userId,
    type: 'organization.member_added',
    title: 'Welcome',
    body: 'You were added.',
  });
}

describe('PrismaNotificationRepository (integration)', () => {
  let database: TestDatabase;
  let prisma: PrismaService;
  let repository: PrismaNotificationRepository;
  let cleaner: DatabaseCleaner;

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    const dbUrl = database.url;
    process.env['DATABASE_URL'] = dbUrl;

    prisma = new PrismaService();
    await prisma.onModuleInit();
    repository = systemScoped(prisma, new PrismaNotificationRepository(prisma));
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
        { id: ORG_ID, name: 'Notifications Org', slug: 'notifications-org' },
        { id: OTHER_ORG_ID, name: 'Other Org', slug: 'notifications-other' },
      ],
    });
    await prisma.db.user.createMany({
      data: [
        { id: USER_ID, email: 'notify@test.com', name: 'Notify', updatedAt: new Date() },
        { id: OTHER_USER_ID, email: 'other-notify@test.com', name: 'Other', updatedAt: new Date() },
      ],
    });
  });

  it('treats a redelivered deterministic id as a no-op', async () => {
    const entity = notification('019dd1a5-9235-70db-8d57-54020000000a', USER_ID);

    await repository.create(entity);
    await repository.create(entity);

    expect(await prisma.db.notification.count({ where: { organizationId: ORG_ID } })).toBe(1);
  });

  it('counts unread notifications on the primary, not on a replica that is behind', async () => {
    const staleReplica = await createMigratedTestDatabase();
    vi.stubEnv('DATABASE_REPLICA_URL', staleReplica.url);
    const routed = new PrismaService();
    try {
      await routed.onModuleInit();
      await repository.create(notification(generateId(), USER_ID));

      const unread = await systemScoped(
        routed,
        new PrismaNotificationRepository(routed),
      ).countUnread(ORG_ID, USER_ID);

      expect(unread).toBe(1);
    } finally {
      vi.unstubAllEnvs();
      await routed.onApplicationShutdown();
      await staleReplica.drop();
    }
  });

  it('treats a recipient deleted before delivery as a no-op', async () => {
    await prisma.db.user.delete({ where: { id: USER_ID } });

    await repository.create(notification('019dd1a5-9235-70db-8d57-540200000014', USER_ID));

    expect(await prisma.db.notification.count()).toBe(0);
  });

  it('treats an organization deleted before delivery as a no-op', async () => {
    await prisma.db.organization.delete({ where: { id: ORG_ID } });

    await repository.create(notification('019dd1a5-9235-70db-8d57-540200000015', USER_ID));

    expect(await prisma.db.notification.count()).toBe(0);
  });

  it('still rejects a write the database refuses for any other reason', async () => {
    await expect(repository.create(notification('not-a-uuid', USER_ID))).rejects.toMatchObject({
      code: 'P2007',
    });
  });

  it('scopes the list to the organization and the user', async () => {
    await repository.create(notification('019dd1a5-9235-70db-8d57-54020000000b', USER_ID));
    await repository.create(notification('019dd1a5-9235-70db-8d57-54020000000c', OTHER_USER_ID));
    await repository.create(
      notification('019dd1a5-9235-70db-8d57-54020000000d', USER_ID, {
        organizationId: OTHER_ORG_ID,
      }),
    );

    const result = await repository.findAllCursor({
      organizationId: ORG_ID,
      userId: USER_ID,
      limit: 10,
      unreadOnly: false,
    });

    expect(result.items.map((item) => item.id)).toEqual(['019dd1a5-9235-70db-8d57-54020000000b']);
  });

  it('paginates same-timestamp notifications on the id tiebreaker', async () => {
    const sameTime = new Date('2026-03-01T00:00:00.000Z');
    const base = {
      id: '',
      organizationId: ORG_ID,
      userId: USER_ID,
      type: 't',
      title: 't',
      body: 'b',
      data: {},
      readAt: null,
      createdAt: sameTime,
    };
    for (const id of [
      '019dd1a5-9235-70db-8d57-540200000011',
      '019dd1a5-9235-70db-8d57-540200000012',
      '019dd1a5-9235-70db-8d57-540200000013',
    ]) {
      await prisma.db.notification.create({ data: { ...base, id } });
    }

    const first = await repository.findAllCursor({
      organizationId: ORG_ID,
      userId: USER_ID,
      limit: 2,
      unreadOnly: false,
    });
    expect(first.items).toHaveLength(2);
    expect(first.hasMore).toBe(true);

    const last = first.items[first.items.length - 1];
    const second = await repository.findAllCursor({
      organizationId: ORG_ID,
      userId: USER_ID,
      limit: 2,
      unreadOnly: false,
      startingAfter: { createdAt: last.createdAt, id: last.id },
    });
    expect(second.items).toHaveLength(1);
    expect(second.hasMore).toBe(false);
  });

  it('filters unread notifications and counts them per user', async () => {
    const read = notification('019dd1a5-9235-70db-8d57-54020000000e', USER_ID);
    const unread = notification('019dd1a5-9235-70db-8d57-54020000000f', USER_ID);
    await repository.create(read);
    await repository.create(unread);
    await repository.markRead(ORG_ID, USER_ID, read.id, new Date());

    const result = await repository.findAllCursor({
      organizationId: ORG_ID,
      userId: USER_ID,
      limit: 10,
      unreadOnly: true,
    });

    expect(result.items.map((item) => item.id)).toEqual([unread.id]);
    expect(await repository.countUnread(ORG_ID, USER_ID)).toBe(1);
  });

  it('cannot mark another user notification as read', async () => {
    const id = '019dd1a5-9235-70db-8d57-540200000010';
    await repository.create(notification(id, OTHER_USER_ID));

    expect(await repository.markRead(ORG_ID, USER_ID, id, new Date())).toBe(false);
    expect(await repository.exists(ORG_ID, OTHER_USER_ID, id)).toBe(true);
  });

  it('deletes only read notifications that are past the retention window', async () => {
    const retentionMs = 90 * 86_400_000;
    const old = new Date(Date.now() - retentionMs - 60_000);
    const recent = new Date(Date.now() - retentionMs + 60_000);
    const row = (id: string, createdAt: Date, readAt: Date | null) => ({
      id,
      organizationId: ORG_ID,
      userId: USER_ID,
      type: 't',
      title: 't',
      body: 'b',
      createdAt,
      readAt,
    });
    const oldUnread = '019dd1a5-9235-70db-8d57-540200000022';
    const recentRead = '019dd1a5-9235-70db-8d57-540200000023';
    await prisma.db.notification.createMany({
      data: [
        row('019dd1a5-9235-70db-8d57-540200000021', old, old),
        row(oldUnread, old, null),
        row(recentRead, recent, recent),
      ],
    });

    expect(await repository.deleteReadOlderThan(90, 10)).toBe(1);

    const remaining = await prisma.db.notification.findMany({ select: { id: true } });
    expect(remaining.map(({ id }) => id).sort()).toEqual([oldUnread, recentRead]);
  });
}, 90_000);
