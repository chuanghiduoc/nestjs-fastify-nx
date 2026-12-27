import { Injectable } from '@nestjs/common';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import { takePage } from '@nestjs-fastify-nx/shared';
import type {
  FindSessionsCursorOptions,
  FindSessionsCursorResult,
  SessionRepositoryPort,
} from './session-repository.port';

@Injectable()
export class PrismaSessionRepository implements SessionRepositoryPort {
  constructor(private readonly prisma: PrismaService) {}

  async findAllCursor(options: FindSessionsCursorOptions): Promise<FindSessionsCursorResult> {
    const { userId, startingAfter, limit, activeOnly, now } = options;

    // Primary, not a replica: a caller who just revoked a device must not be shown it again by a
    // lagging read.
    const rows = await this.prisma
      .writeTarget()
      .orm.public.Session.where({ userId })
      .select('id', 'userId', 'ipAddress', 'userAgent', 'expiresAt', 'createdAt', 'updatedAt')
      .with((query) => activeOnly && query.where((row) => row.expiresAt.gt(now)))
      .orderBy([(row) => row.createdAt.desc(), (row) => row.id.desc()])
      .with(
        (query) =>
          startingAfter &&
          query.where((row) => row.createdAt.lte(startingAfter.createdAt)).cursor(startingAfter),
      )
      .limit(limit + 1)
      .all();

    return takePage(rows, limit);
  }

  async deleteForUser(userId: string, id: string): Promise<boolean> {
    const count = await this.prisma
      .writeTarget()
      .orm.public.Session.where({ id, userId })
      .deleteAndCount();
    return count > 0;
  }

  async deleteAllForUser(userId: string): Promise<number> {
    return this.prisma.writeTarget().orm.public.Session.where({ userId }).deleteAndCount();
  }

  async deleteAllForUserExcept(userId: string, keepSessionId: string): Promise<number> {
    return this.prisma
      .writeTarget()
      .orm.public.Session.where({ userId })
      .where((row) => row.id.neq(keepSessionId))
      .deleteAndCount();
  }

  async deleteExpired(graceDays: number, limit: number): Promise<number> {
    const client = this.prisma.writeTarget();
    const { affectedRows } = await client.execute(
      client.raw.sql`
        DELETE FROM "sessions"
         WHERE id IN (
           SELECT id FROM "sessions"
            WHERE "expiresAt" < NOW() - make_interval(days => ${graceDays})
            LIMIT ${limit}
         )`
        .affectedCount()
        .build(),
    );
    return affectedRows;
  }
}
