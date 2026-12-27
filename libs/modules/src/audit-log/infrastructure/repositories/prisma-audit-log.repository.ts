import { Injectable, Logger } from '@nestjs/common';
import {
  PrismaService,
  isUniqueViolation,
  jsonObjectOrEmpty,
  type JsonValue,
} from '@nestjs-fastify-nx/infra/database';
import { takePage } from '@nestjs-fastify-nx/shared';
import type {
  AuditLogRepositoryPort,
  FindAuditLogsCursorOptions,
  FindAuditLogsCursorResult,
} from '../../domain/ports/audit-log-repository.port';
import { AuditLog } from '../../domain/entities/audit-log.entity';

@Injectable()
export class PrismaAuditLogRepository implements AuditLogRepositoryPort {
  private readonly logger = new Logger(PrismaAuditLogRepository.name);

  constructor(private readonly prisma: PrismaService) {}

  async append(entry: AuditLog): Promise<void> {
    try {
      const write = (): Promise<unknown> =>
        this.prisma.runTenantScoped(
          (client) =>
            client.orm.public.AuditLog.createAndCount([
              {
                id: entry.id,
                organizationId: entry.organizationId,
                userId: entry.userId,
                action: entry.action,
                resource: entry.resource,
                metadata: entry.metadata as JsonValue,
                ipAddress: entry.ipAddress,
                userAgent: entry.userAgent,
                createdAt: entry.createdAt,
              },
            ]),
          { readOnly: false },
        );
      await (entry.organizationId
        ? this.prisma.runInOrganization(entry.organizationId, write)
        : this.prisma.runAsSystem(write));
    } catch (err) {
      // PK collision on outbox redelivery — idempotency signal, not a real error.
      if (isUniqueViolation(err)) {
        this.logger.debug(
          `audit_logs duplicate id=${entry.id} action=${entry.action} — outbox redelivery, ignoring`,
        );
        return;
      }
      // All other failures must propagate so the outbox relay records lastError.
      throw err;
    }
  }

  async findAllCursor(options: FindAuditLogsCursorOptions): Promise<FindAuditLogsCursorResult> {
    const { organizationId, startingAfter, limit, action, resource, userId } = options;
    const { occurredFrom, occurredUntil } = options;

    // `audit_logs` is behind row-level security, so the read has to run with the tenant setting
    // bound on the same transaction the query uses. A plain readTarget() query is not rejected —
    // it silently returns zero rows, which would read as "this organization has no audit trail".
    const rows = await this.prisma.withTenantContext(
      (client) =>
        client.orm.public.AuditLog.where({ organizationId })
          .with((query) => action && query.where({ action }))
          .with((query) => resource && query.where({ resource }))
          .with((query) => userId && query.where({ userId }))
          .with((query) => occurredFrom && query.where((row) => row.createdAt.gte(occurredFrom)))
          .with((query) => occurredUntil && query.where((row) => row.createdAt.lte(occurredUntil)))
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
        AuditLog.reconstitute({ ...row, metadata: jsonObjectOrEmpty(row.metadata) }),
      ),
      hasMore,
    };
  }
}
