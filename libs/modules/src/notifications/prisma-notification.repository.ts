import { Injectable, Logger } from '@nestjs/common';
import {
  PrismaService,
  isForeignKeyViolation,
  jsonObjectOrEmpty,
} from '@nestjs-fastify-nx/infra/database';
import { Prisma } from '@nestjs-fastify-nx/infra/database';
import { keysetAfter, takePage } from '@nestjs-fastify-nx/shared';
import { Notification } from './notification.entity';
import type {
  FindNotificationsCursorOptions,
  FindNotificationsCursorResult,
  NotificationRepositoryPort,
} from './notification-repository.port';

type NotificationRow = {
  id: string;
  organizationId: string;
  userId: string;
  type: string;
  title: string;
  body: string;
  data: Prisma.JsonValue;
  readAt: Date | null;
  createdAt: Date;
};

const RECIPIENT_FOREIGN_KEYS: readonly string[] = [
  'notifications_userId_fkey',
  'notifications_organizationId_fkey',
];

function toEntity(row: NotificationRow): Notification {
  return Notification.reconstitute({ ...row, data: jsonObjectOrEmpty(row.data) });
}

@Injectable()
export class PrismaNotificationRepository implements NotificationRepositoryPort {
  private readonly logger = new Logger(PrismaNotificationRepository.name);

  constructor(private readonly prisma: PrismaService) {}

  async findAllCursor(
    options: FindNotificationsCursorOptions,
  ): Promise<FindNotificationsCursorResult> {
    const { organizationId, userId, startingAfter, limit, unreadOnly } = options;

    const where: Prisma.NotificationWhereInput = { organizationId, userId };
    if (unreadOnly) where.readAt = null;
    if (startingAfter) where.AND = [keysetAfter(startingAfter)];

    const rows = await this.prisma.runTenantScoped(
      (client) =>
        client.notification.findMany({
          where,
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: limit + 1,
        }),
      { readOnly: true },
    );

    const { items, hasMore } = takePage(rows, limit);
    return { items: items.map(toEntity), hasMore };
  }

  async countUnread(organizationId: string, userId: string): Promise<number> {
    return this.prisma.runTenantScoped(
      (client) => client.notification.count({ where: { organizationId, userId, readAt: null } }),
      { readOnly: false },
    );
  }

  async create(notification: Notification): Promise<void> {
    try {
      await this.prisma.runTenantScoped(
        (client) =>
          client.notification.create({
            data: {
              id: notification.id,
              organizationId: notification.organizationId,
              userId: notification.userId,
              type: notification.type,
              title: notification.title,
              body: notification.body,
              data: notification.data as Prisma.InputJsonValue,
              createdAt: notification.createdAt,
            },
          }),
        { readOnly: false },
      );
    } catch (err) {
      // A deterministic id makes outbox redelivery collide on the primary key; that is the
      // idempotency signal, not a failure.
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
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
    const { count } = await this.prisma.runTenantScoped(
      (client) =>
        client.notification.updateMany({
          where: { id, organizationId, userId, readAt: null },
          data: { readAt },
        }),
      { readOnly: false },
    );
    return count > 0;
  }

  async markAllRead(organizationId: string, userId: string, readAt: Date): Promise<number> {
    const { count } = await this.prisma.runTenantScoped(
      (client) =>
        client.notification.updateMany({
          where: { organizationId, userId, readAt: null },
          data: { readAt },
        }),
      { readOnly: false },
    );
    return count;
  }

  async exists(organizationId: string, userId: string, id: string): Promise<boolean> {
    const row = await this.prisma.runTenantScoped(
      (client) =>
        client.notification.findFirst({
          where: { id, organizationId, userId },
          select: { id: true },
        }),
      { readOnly: false },
    );
    return row !== null;
  }

  deleteReadOlderThan(retentionDays: number, limit: number): Promise<number> {
    return this.prisma.runTenantScoped(
      (client) => client.$executeRaw`
        DELETE FROM "notifications"
         WHERE id IN (
           SELECT id FROM "notifications"
            WHERE "createdAt" < NOW() - (${String(retentionDays)} || ' days')::interval
              AND "readAt" IS NOT NULL
            LIMIT ${limit}
         )`,
      { readOnly: false },
    );
  }
}
