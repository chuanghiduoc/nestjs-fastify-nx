export const AUDIT_LOG_PARTITION_REPOSITORY = Symbol('AUDIT_LOG_PARTITION_REPOSITORY');

export interface AuditLogPartitionRepositoryPort {
  ensureMonth(monthsAhead: number): Promise<void>;
  dropBefore(firstKeptMonth: Date): Promise<number>;
}
