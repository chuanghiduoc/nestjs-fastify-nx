import type { Contract, Models } from '#prisma/contract';
import type { Scalars } from '@prisma/orm-postgres/components/runtime';
import type { Condition, ModelAccessor } from '@prisma/orm-postgres/orm-client';
import type {
  PostgresClient,
  PostgresQueryMembers,
  PostgresTransactionContext,
} from '@prisma/orm-postgres/runtime';

export type PrismaClient = PostgresClient<Contract>;
export type TransactionClient = PostgresTransactionContext<Contract>;
export type DatabaseQueries = PostgresQueryMembers<Contract>;

export type RowCondition = Condition<Contract>;
export type ModelFields<Model extends string> = ModelAccessor<Contract, Model, 'public'>;

export type { JsonValue } from '@prisma/orm-postgres/target/codec-types';

export type User = Scalars<Models.public_User>;
export type StoredFile = Scalars<Models.public_StoredFile>;
export type OutboxEvent = Scalars<Models.public_OutboxEvent>;
export type AuditLog = Scalars<Models.public_AuditLog>;
