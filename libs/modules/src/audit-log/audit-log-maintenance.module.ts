import { Module } from '@nestjs/common';
import { DatabaseModule } from '@nestjs-fastify-nx/infra/database';
import { AUDIT_LOG_PARTITION_REPOSITORY } from './domain/ports/audit-log-partition-repository.port';
import { PrismaAuditLogPartitionRepository } from './infrastructure/repositories/prisma-audit-log-partition.repository';
import { EnsureAuditLogPartitionsHandler } from './application/commands/ensure-audit-log-partitions';
import { PurgeAuditLogPartitionsHandler } from './application/commands/purge-audit-log-partitions';

@Module({
  imports: [DatabaseModule],
  providers: [
    { provide: AUDIT_LOG_PARTITION_REPOSITORY, useClass: PrismaAuditLogPartitionRepository },
    EnsureAuditLogPartitionsHandler,
    PurgeAuditLogPartitionsHandler,
  ],
})
export class AuditLogMaintenanceModule {}
