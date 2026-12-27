import { Injectable } from '@nestjs/common';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import type { AuditLogPartitionRepositoryPort } from '../../domain/ports/audit-log-partition-repository.port';

@Injectable()
export class PrismaAuditLogPartitionRepository implements AuditLogPartitionRepositoryPort {
  constructor(private readonly prisma: PrismaService) {}

  async ensureMonth(monthsAhead: number): Promise<void> {
    const client = this.prisma.writeTarget();
    await client.execute(
      client.raw
        .sql`SELECT ensure_audit_log_partition(NOW() + make_interval(months => ${monthsAhead}))`
        .affectedCount()
        .build(),
    );
  }

  async dropBefore(firstKeptMonth: Date): Promise<number> {
    const month = firstKeptMonth.toISOString().slice(0, 10);
    const client = this.prisma.writeTarget();
    const [result] = await client.query(
      client.raw.sql`SELECT drop_expired_audit_log_partitions(${month}::date) AS dropped`
        .returnsRow({ dropped: 'pg/int4@1' })
        .build(),
    );
    return result.dropped;
  }
}
