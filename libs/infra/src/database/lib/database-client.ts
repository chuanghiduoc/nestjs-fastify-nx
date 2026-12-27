import contractJson from '#prisma/contract.json' with { type: 'json' };
import type { Contract } from '#prisma/contract';
import type { SqlMiddleware } from '@prisma/orm-postgres/family-runtime';
import postgres from '@prisma/orm-postgres/runtime';
import { contractFromJson } from '@prisma/orm-postgres/static';
import { Pool } from 'pg';
import { intEnv } from '@nestjs-fastify-nx/shared';
import type { PrismaClient } from './prisma-types';

const UNANSWERED_QUERY_GRACE_MS = 5_000;
const TCP_KEEPALIVE_DELAY_MS = 10_000;

const contract = contractFromJson<Contract>(contractJson);

type DatabaseLog = NonNullable<Parameters<typeof postgres>[0]['log']>;

export interface DatabaseOptions {
  readonly url: string;
  readonly poolMax: number;
  readonly poolMin: number;
  readonly applicationName: string;
  readonly middleware: readonly SqlMiddleware[];
  readonly log: DatabaseLog;
}

export interface Database {
  readonly client: PrismaClient;
  close(): Promise<void>;
}

function createPool(options: DatabaseOptions): Pool {
  const statementTimeoutMs = intEnv('DATABASE_STATEMENT_TIMEOUT_MS', 30_000);
  const pool = new Pool({
    connectionString: options.url,
    max: options.poolMax,
    min: options.poolMin,
    idleTimeoutMillis: intEnv('DATABASE_IDLE_TIMEOUT_MS', 10_000),
    connectionTimeoutMillis: intEnv('DATABASE_CONNECTION_TIMEOUT_MS', 5_000),
    statement_timeout: statementTimeoutMs,
    query_timeout: statementTimeoutMs && statementTimeoutMs + UNANSWERED_QUERY_GRACE_MS,
    keepAlive: true,
    keepAliveInitialDelayMillis: TCP_KEEPALIVE_DELAY_MS,
    application_name: options.applicationName,
  });
  pool.on('error', (err) => options.log.warn({ err, event: 'idle connection lost' }));
  return pool;
}

export function createDatabase(options: DatabaseOptions): Database {
  const pool = createPool(options);
  const client = postgres({
    contract,
    pg: pool,
    middleware: [...options.middleware],
    log: options.log,
    transactionOptions: { timeout: intEnv('DATABASE_TX_TIMEOUT_MS', 30_000) },
  });
  return {
    client,
    close: async () => {
      await client.close();
      await pool.end();
    },
  };
}
