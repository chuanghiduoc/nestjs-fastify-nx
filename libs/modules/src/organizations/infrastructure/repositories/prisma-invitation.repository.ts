import { Injectable } from '@nestjs/common';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import { takePage } from '@nestjs-fastify-nx/shared';
import type {
  FindInvitationsCursorOptions,
  FindInvitationsCursorResult,
  InvitationRepositoryPort,
  InvitationStatus,
} from '../../domain/ports/invitation-repository.port';
import { pendingInvitation } from './pending-invitation.where';

@Injectable()
export class PrismaInvitationRepository implements InvitationRepositoryPort {
  constructor(private readonly prisma: PrismaService) {}

  async findAllCursor(options: FindInvitationsCursorOptions): Promise<FindInvitationsCursorResult> {
    const { organizationId, startingAfter, limit, status, email } = options;

    const rows = await this.prisma
      .writeTarget()
      .orm.public.Invitation.where({ organizationId })
      .with(
        (query) =>
          status &&
          (status === 'pending'
            ? query.where(pendingInvitation(new Date()))
            : query.where({ status })),
      )
      .with((query) => email && query.where({ email: email.toLowerCase() }))
      .orderBy([(row) => row.createdAt.desc(), (row) => row.id.desc()])
      .with(
        (query) =>
          startingAfter &&
          query.where((row) => row.createdAt.lte(startingAfter.createdAt)).cursor(startingAfter),
      )
      .limit(limit + 1)
      .all();

    const { items, hasMore } = takePage(rows, limit);
    return {
      items: items.map((row) => ({ ...row, status: row.status as InvitationStatus })),
      hasMore,
    };
  }

  async exists(organizationId: string, id: string): Promise<boolean> {
    const row = await this.prisma
      .writeTarget()
      .orm.public.Invitation.where({ id, organizationId })
      .select('id')
      .first();
    return row !== null;
  }

  // Compare-and-set on the live row: a second concurrent cancel matches zero rows and is reported
  // as "not pending" rather than silently succeeding twice.
  async cancelPending(organizationId: string, id: string): Promise<boolean> {
    const count = await this.prisma.transaction((client) =>
      client.orm.public.Invitation.where({ id, organizationId, status: 'pending' }).updateAndCount({
        status: 'canceled',
      }),
    );
    return count > 0;
  }

  async deleteExpired(retentionDays: number, limit: number): Promise<number> {
    const client = this.prisma.writeTarget();
    const { affectedRows } = await client.execute(
      client.raw.sql`
        DELETE FROM "invitations"
         WHERE id IN (
           SELECT id FROM "invitations"
            WHERE "expiresAt" < NOW() - make_interval(days => ${retentionDays})
            LIMIT ${limit}
         )`
        .affectedCount()
        .build(),
    );
    return affectedRows;
  }
}
