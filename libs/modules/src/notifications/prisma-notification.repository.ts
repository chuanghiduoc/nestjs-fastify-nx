import { Injectable, Logger } from '@nestjs/common';
import {
  PrismaService,
  isForeignKeyViolation,
  isUniqueViolation,
  jsonObjectOrEmpty,
  type JsonValue,
} from '@nestjs-fastify-nx/infra/database';
import { takePage } from '@nestjs-fastify-nx/shared';
import { Notification } from './notification.entity';
import type {
  FindNotificationsCursorOptions,
  FindNotificationsCursorResult,
  NotificationRepositoryPort,
} from './notification-repository.port';

const RECIPIENT_FOREIGN_KEYS: readonly string[] = [
  'notifications_userId_fkey',
  'notifications_organizationId_fkey',
];

@Injectable()
export class PrismaNotificationRepository implements NotificationRepositoryPort {
  private readonly logger = new Logger(PrismaNotificationRepository.name);

  constructor(private readonly prisma: PrismaService) {}

  async findAllCursor(
    options: FindNotificationsCursorOptions,
  ): Promise<FindNotificationsCursorResult> {
    const { organizationId, userId, startingAfter, limit, unreadOnly } = options;
    const rows = await this.prisma.runTenantScoped(
      ({ orm }) =>
        orm.public.Notification.where({ organizationId, userId })
          .with((query) => unreadOnly && query.where({ readAt: null }))
          .orderBy([(row) => row.createdAt.desc(), (row) => row.id.desc()])
          .with(
            (query) =>
              startingAfter &&
              query
                .where((row) => row.createdAt.lte(startingAfter.createdAt))
                .cursor(startingAfter),
          )
          .limit(limit + 1)
          .all(),
      { readOnly: true },
    );

    const { items, hasMore } = takePage(rows, limit);
    return {
      items: items.map((row) =>
        Notification.reconstitute({ ...row, data: jsonObjectOrEmpty(row.data) }),
      ),
      hasMore,
    };
  }

  async countUnread(organizationId: string, userId: string): Promise<number> {
    const { unread } = await this.prisma.runTenantScoped(
      ({ orm }) =>
        orm.public.Notification.where({ organizationId, userId, readAt: null }).aggregate(
          (rows) => ({ unread: rows.count() }),
        ),
      { readOnly: false },
    );
    return unread;
  }

  async create(notification: Notification): Promise<void> {
    try {
      await this.prisma.runTenantScoped(
        ({ orm }) =>
          orm.public.Notification.create({
            id: notification.id,
            organizationId: notification.organizationId,
            userId: notification.userId,
            type: notification.type,
            title: notification.title,
            body: notification.body,
            data: notification.data as JsonValue,
            createdAt: notification.createdAt,
          }),
        { readOnly: false },
      );
    } catch (err) {
      // A deterministic id makes outbox redelivery collide on the primary key; that is the
      // idempotency signal, not a failure.
      if (isUniqueViolation(err)) {
        this.logger.debug(`notifications duplicate id=${notification.id} — redelivery, ignoring`);
        return;
      }
      if (isForeignKeyViolation(err, RECIPIENT_FOREIGN_KEYS)) {
        this.logger.warn(
          `notifications recipient or organization gone id=${notification.id} userId=${notification.userId} organizationId=${notification.organizationId} — nothing to deliver, ignoring`,
        );
        return;
      }
      throw err;
    }
  }

  async markRead(
    organizationId: string,
    userId: string,
    id: string,
    readAt: Date,
  ): Promise<boolean> {
    const updated = await this.prisma.runTenantScoped(
      ({ orm }) =>
        orm.public.Notification.where({ id, organizationId, userId, readAt: null }).updateAndCount({
          readAt,
        }),
      { readOnly: false },
    );
    return updated > 0;
  }

  async markAllRead(organizationId: string, userId: string, readAt: Date): Promise<number> {
    return this.prisma.runTenantScoped(
      ({ orm }) =>
        orm.public.Notification.where({ organizationId, userId, readAt: null }).updateAndCount({
          readAt,
        }),
      { readOnly: false },
    );
  }

  async exists(organizationId: string, userId: string, id: string): Promise<boolean> {
    const row = await this.prisma.runTenantScoped(
      ({ orm }) =>
        orm.public.Notification.where({ id, organizationId, userId }).select('id').first(),
      { readOnly: false },
    );
    return row !== null;
  }

  async deleteReadOlderThan(retentionDays: number, limit: number): Promise<number> {
    const { affectedRows } = await this.prisma.runTenantScoped(
      (client) =>
        client.execute(
          client.raw.sql`
            DELETE FROM "notifications"
             WHERE id IN (
               SELECT id FROM "notifications"
                WHERE "createdAt" < NOW() - make_interval(days => ${retentionDays})
                  AND "readAt" IS NOT NULL
                LIMIT ${limit}
             )`
            .affectedCount()
            .build(),
        ),
      { readOnly: false },
    );
    return affectedRows;
  }
}
