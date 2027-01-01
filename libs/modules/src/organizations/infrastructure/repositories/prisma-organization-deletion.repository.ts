import { Injectable } from '@nestjs/common';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import type {
  DeletionConfirmation,
  DeletionRequest,
  DueDeletion,
  MemberlessSchedule,
  OrganizationDeletionRepositoryPort,
} from '../../domain/ports/organization-deletion-repository.port';

@Injectable()
export class PrismaOrganizationDeletionRepository implements OrganizationDeletionRepositoryPort {
  constructor(private readonly prisma: PrismaService) {}

  async requestUnlessScheduled(request: DeletionRequest): Promise<boolean> {
    const { organizationId, requesterId, tokenHash, tokenExpiresAt } = request;
    const { affectedRows } = await this.prisma.runTenantScoped(
      (client) =>
        client.execute(
          client.raw.sql`
            INSERT INTO "organization_deletions"
              ("organizationId", "requesterId", "tokenHash", "tokenExpiresAt")
            VALUES (
              ${organizationId}::uuid, ${requesterId}::uuid, ${tokenHash},
              ${tokenExpiresAt.toISOString()}::timestamptz
            )
            ON CONFLICT ("organizationId") DO UPDATE
               SET "requesterId" = EXCLUDED."requesterId",
                   "tokenHash" = EXCLUDED."tokenHash",
                   "tokenExpiresAt" = EXCLUDED."tokenExpiresAt",
                   "createdAt" = NOW()
             WHERE "organization_deletions"."deleteAfter" IS NULL`
            .affectedCount()
            .build(),
        ),
      { readOnly: false },
    );
    return affectedRows > 0;
  }

  async confirm(confirmation: DeletionConfirmation): Promise<boolean> {
    const { organizationId, requesterId, tokenHash, confirmedAt, deleteAfter } = confirmation;
    const count = await this.prisma.runTenantScoped(
      (client) =>
        client.orm.public.OrganizationDeletion.where({ organizationId, requesterId, tokenHash })
          .where((row) => row.tokenExpiresAt.gt(confirmedAt))
          .updateAndCount({ deleteAfter, tokenHash: null, tokenExpiresAt: null }),
      { readOnly: false },
    );
    return count > 0;
  }

  async findScheduledTime(organizationId: string): Promise<Date | null> {
    const row = await this.prisma.runTenantScoped(
      (client) =>
        client.orm.public.OrganizationDeletion.where({ organizationId })
          .select('deleteAfter')
          .first(),
      { readOnly: false },
    );
    return row?.deleteAfter ?? null;
  }

  async removeAndReturnScheduledTime(organizationId: string): Promise<Date | null> {
    const [removed] = await this.prisma.runTenantScoped(
      (client) => {
        const { deleteAfter } = client.sql.public.organization_deletions.columns;
        return client.query(
          client.raw.sql`
            DELETE FROM "organization_deletions"
             WHERE "organizationId" = ${organizationId}::uuid
            RETURNING "deleteAfter"`
            .returnsRow({ deleteAfter })
            .build(),
        );
      },
      { readOnly: false },
    );
    return removed?.deleteAfter ?? null;
  }

  async scheduleMemberless(schedule: MemberlessSchedule): Promise<string[]> {
    const { minAgeDays, limit, deleteAfter } = schedule;
    const rows = await this.prisma.runTenantScoped(
      (client) => {
        const { organizationId } = client.sql.public.organization_deletions.columns;
        return client.query(
          client.raw.sql`
            INSERT INTO "organization_deletions" ("organizationId", "deleteAfter")
            SELECT o.id, ${deleteAfter.toISOString()}::timestamptz
              FROM "organizations" o
             WHERE o."createdAt" < NOW() - make_interval(days => ${minAgeDays})
               AND NOT EXISTS (SELECT 1 FROM "members" m WHERE m."organizationId" = o.id)
               AND NOT EXISTS (
                 SELECT 1
                   FROM "organization_deletions" d
                  WHERE d."organizationId" = o.id AND d."deleteAfter" IS NOT NULL
               )
             LIMIT ${limit}
            ON CONFLICT ("organizationId") DO UPDATE
               SET "requesterId" = NULL,
                   "tokenHash" = NULL,
                   "tokenExpiresAt" = NULL,
                   "deleteAfter" = EXCLUDED."deleteAfter"
             WHERE "organization_deletions"."deleteAfter" IS NULL
            RETURNING "organizationId"`
            .returnsRow({ organizationId })
            .build(),
        );
      },
      { readOnly: false },
    );
    return rows.map(({ organizationId }) => organizationId);
  }

  async findDue(limit: number, after?: DueDeletion): Promise<DueDeletion[]> {
    const rows = await this.prisma.runTenantScoped(
      (client) =>
        client.orm.public.OrganizationDeletion.where((row) => row.deleteAfter.lte(new Date()))
          .orderBy([(row) => row.deleteAfter.asc(), (row) => row.organizationId.asc()])
          .with(
            (query) =>
              after && query.where((row) => row.deleteAfter.gte(after.deleteAfter)).cursor(after),
          )
          .select('organizationId', 'deleteAfter')
          .limit(limit)
          .all(),
      { readOnly: false },
    );
    return rows.flatMap(({ organizationId, deleteAfter }) =>
      deleteAfter ? [{ organizationId, deleteAfter }] : [],
    );
  }

  async deleteOrganizationIfDue(organizationId: string): Promise<boolean> {
    const { affectedRows } = await this.prisma.runTenantScoped(
      (client) =>
        client.execute(
          client.raw.sql`
            WITH due AS (
              SELECT "organizationId"
                FROM "organization_deletions"
               WHERE "organizationId" = ${organizationId}::uuid
                 AND "deleteAfter" <= NOW()
                 FOR UPDATE
            )
            DELETE FROM "organizations"
             WHERE id IN (SELECT "organizationId" FROM due)`
            .affectedCount()
            .build(),
        ),
      { readOnly: false },
    );
    return affectedRows > 0;
  }
}
