import type { PrismaClient, TransactionClient } from './generated/prisma/client';

export declare class PrismaService {
  get db(): PrismaClient;
  get dbRead(): PrismaClient;
  writeTarget(): TransactionClient;
  readTarget(): TransactionClient;
  transaction<R>(fn: (client: TransactionClient) => Promise<R>): Promise<R>;
  withTenantContext<R>(fn: (client: TransactionClient) => Promise<R>): Promise<R>;
  runTenantScoped<R>(
    fn: (client: TransactionClient) => Promise<R>,
    options: { readOnly: boolean },
  ): Promise<R>;
}

export interface EventPublisherPort {
  publish(event: unknown): Promise<void>;
  publishAll(events: readonly unknown[]): Promise<void>;
}
