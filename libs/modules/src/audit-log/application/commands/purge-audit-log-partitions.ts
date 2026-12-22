import { Inject, Logger } from '@nestjs/common';
import { Command, CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import { positiveIntEnv } from '@nestjs-fastify-nx/shared';
import {
  AUDIT_LOG_PARTITION_REPOSITORY,
  type AuditLogPartitionRepositoryPort,
} from '../../domain/ports/audit-log-partition-repository.port';

function firstKeptMonth(now: Date, retentionMonths: number): Date {
  // Retention includes the active month: 1 keeps only current, 12 keeps current + 11 prior.
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (retentionMonths - 1), 1));
}

export class PurgeAuditLogPartitionsCommand extends Command<number> {}

@CommandHandler(PurgeAuditLogPartitionsCommand)
export class PurgeAuditLogPartitionsHandler implements ICommandHandler<
  PurgeAuditLogPartitionsCommand,
  number
> {
  private readonly logger = new Logger(PurgeAuditLogPartitionsHandler.name);

  constructor(
    @Inject(AUDIT_LOG_PARTITION_REPOSITORY)
    private readonly partitions: AuditLogPartitionRepositoryPort,
  ) {}

  async execute(): Promise<number> {
    const month = firstKeptMonth(new Date(), positiveIntEnv('AUDIT_LOG_RETENTION_MONTHS', 12));
    const dropped = await this.partitions.dropBefore(month);
    this.logger.log(
      `Purged ${dropped} audit_logs partition(s) older than ${month.toISOString().slice(0, 7)}`,
    );
    return dropped;
  }
}
