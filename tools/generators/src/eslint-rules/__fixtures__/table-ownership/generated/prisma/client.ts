import type { PrismaClient } from './internal/class';
import * as Prisma from './internal/prismaNamespace';

export type { PrismaClient } from './internal/class';
export type { UserInclude, UserWhereInput } from './models/User';
export { Prisma };

export type TransactionClient = Parameters<PrismaClient['$transaction']>[0] extends (
  client: infer TX,
) => Promise<unknown>
  ? TX
  : never;
