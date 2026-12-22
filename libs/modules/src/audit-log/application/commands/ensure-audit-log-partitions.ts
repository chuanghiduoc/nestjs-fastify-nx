import { Inject, Logger } from '@nestjs/common';
import { Command, CommandHandler, type ICommandHandler } from '@nestjs/cqrs';
import {
  AUDIT_LOG_PARTITION_REPOSITORY,
  type AuditLogPartitionRepositoryPort,
} from '../../domain/ports/audit-log-partition-repository.port';

const MONTHS_AHEAD = [0, 1, 2] as const;

export class EnsureAuditLogPartitionsCommand extends Command<void> {}

@CommandHandler(EnsureAuditLogPartitionsCommand)
export class EnsureAuditLogPartitionsHandler implements ICommandHandler<
  EnsureAuditLogPartitionsCommand,
  void
> {
  private readonly logger = new Logger(EnsureAuditLogPartitionsHandler.name);

  constructor(
    @Inject(AUDIT_LOG_PARTITION_REPOSITORY)
    private readonly partitions: AuditLogPartitionRepositoryPort,
  ) {}

  async execute(): Promise<void> {
    for (const monthsAhead of MONTHS_AHEAD) await this.partitions.ensureMonth(monthsAhead);
    this.logger.log('Ensured audit_logs partitions for current + next 2 months');
  }
}
