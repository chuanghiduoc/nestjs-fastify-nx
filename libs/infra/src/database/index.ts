export { DatabaseModule } from './lib/database.module';
export { DatabaseMaintenanceModule } from './lib/database-maintenance.module';
export { DatabaseHeartbeatService } from './lib/database-heartbeat.service';
export { DatabaseVacuumService } from './lib/database-vacuum.service';
export { PrismaService, type TransactionClient } from './lib/prisma.service';
export { RowSecurityCheckService } from './lib/row-security-check.service';
export { PrismaReplicationLagHealthIndicator } from './lib/prisma-replication-lag.health';
export { escapeLikePattern, jsonObjectOrEmpty } from './lib/query-helpers';
export { isForeignKeyViolation } from './lib/foreign-key-violation';
export { isOwnerRetainedViolation } from './lib/owner-retained-violation';

// Prisma 7 `prisma-client` generator emits the client into this lib's source tree
// (see prisma/schema.prisma `output`). Re-export it here so consumers depend on the
// database lib's public API instead of reaching into the generated path — keeps the
// generated client behind one project boundary and lets `tsc --build` resolve it
// through project-reference declarations.
export { PrismaClient, Prisma } from './generated/prisma/client';
export type {
  User,
  Session,
  Account,
  Verification,
  StoredFile,
  OutboxEvent,
  AuditLog,
} from './generated/prisma/client';
