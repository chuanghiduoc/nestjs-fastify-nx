export interface TransactionPort {
  transaction<R>(work: () => Promise<R>): Promise<R>;
  runInOrganization<R>(organizationId: string, work: () => Promise<R>): Promise<R>;
}

export const TRANSACTION_PORT: unique symbol = Symbol('TransactionPort');
