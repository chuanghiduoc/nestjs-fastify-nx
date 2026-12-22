import { Injectable } from '@nestjs/common';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import type { AuditLogPartitionRepositoryPort } from '../../domain/ports/audit-log-partition-repository.port';

@Injectable()
export class PrismaAuditLogPartitionRepository implements AuditLogPartitionRepositoryPort {
  constructor(private readonly prisma: PrismaService) {}

  async ensureMonth(monthsAhead: number): Promise<void> {
    await this.prisma.writeTarget()
      .$executeRaw`SELECT ensure_audit_log_partition(NOW() + (${monthsAhead} || ' months')::interval)`;
  }

  async dropBefore(firstKeptMonth: Date): Promise<number> {
    const month = firstKeptMonth.toISOString().slice(0, 10);
    const [result] = await this.prisma.writeTarget().$queryRaw<{ dropped: number }[]>`
      SELECT drop_expired_audit_log_partitions(${month}::date) AS dropped`;
    return Number(result.dropped);
  }
}
