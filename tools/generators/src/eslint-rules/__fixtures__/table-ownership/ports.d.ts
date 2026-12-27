import type { DatabaseQueries, PrismaClient, TransactionClient } from '@fixture/database';

export declare class PrismaService {
  get db(): PrismaClient;
  get dbRead(): PrismaClient;
  writeTarget(): DatabaseQueries;
  readTarget(): DatabaseQueries;
  transaction<R>(fn: (client: TransactionClient) => PromiseLike<R>): Promise<R>;
  withTenantContext<R>(fn: (client: TransactionClient) => PromiseLike<R>): Promise<R>;
  runTenantScoped<R>(
    fn: (client: TransactionClient) => PromiseLike<R>,
    options: { readOnly: boolean },
  ): Promise<R>;
}

export interface EventPublisherPort {
  publish(event: unknown): Promise<void>;
  publishAll(events: readonly unknown[]): Promise<void>;
}

export interface TransactionPort {
  transaction<R>(work: () => Promise<R>): Promise<R>;
}
