export { DatabaseModule } from './lib/database.module';
export { DatabaseMaintenanceModule } from './lib/database-maintenance.module';
export { DatabaseHeartbeatService } from './lib/database-heartbeat.service';
export { DatabaseVacuumService } from './lib/database-vacuum.service';
export { bindTransactionActor } from './lib/transaction-actor';
export { holdTransactionLock } from './lib/transaction-lock';
export { PrismaService } from './lib/prisma.service';
export { RowSecurityCheckService } from './lib/row-security-check.service';
export { PrismaReplicationLagHealthIndicator } from './lib/prisma-replication-lag.health';
export {
  containsPattern,
  escapeLikePattern,
  jsonObjectOrEmpty,
  startsWithPattern,
} from './lib/query-helpers';
export {
  isConnectionFailure,
  isConstraintViolation,
  isForeignKeyViolation,
  isOwnerRetainedViolation,
  isUniqueViolation,
  isWriteConflict,
} from './lib/database-errors';
export type {
  AuditLog,
  DatabaseQueries,
  JsonValue,
  ModelFields,
  OutboxEvent,
  PrismaClient,
  RowCondition,
  StoredFile,
  TransactionClient,
  User,
} from './lib/prisma-types';
