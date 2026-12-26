import { vi } from 'vitest';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import { AUTH_TEST_ORIGIN } from './auth-test-instance';

export interface MigratedTestDatabase {
  readonly url: string;
  drop(): Promise<void>;
}

export interface AuthTestDatabase {
  readonly prisma: PrismaService;
  close(): Promise<void>;
}

const AGGREGATE_CLEANUP_MESSAGE = 'Cleaning up the auth test database failed';

async function attemptAll(steps: readonly (() => Promise<unknown>)[]): Promise<unknown[]> {
  const failures: unknown[] = [];
  for (const step of steps) {
    try {
      await step();
    } catch (error) {
      failures.push(error);
    }
  }
  return failures;
}

export function combineFailures(failures: readonly unknown[]): unknown {
  if (failures.length === 1) return failures[0];
  return new AggregateError(failures, AGGREGATE_CLEANUP_MESSAGE);
}

function rethrowFailures(failures: readonly unknown[]): never {
  throw combineFailures(failures);
}

export async function startAuthTestDatabase(
  database: MigratedTestDatabase,
): Promise<AuthTestDatabase> {
  let prisma: PrismaService;
  try {
    vi.stubEnv('DATABASE_URL', database.url);
    vi.stubEnv('DATABASE_REPLICA_URL', undefined);
    vi.stubEnv('DB_PASSWORD_FILE', undefined);
    vi.stubEnv('DATABASE_POOL_MIN', '0');
    vi.stubEnv('DATABASE_POOL_MAX', '2');
    vi.stubEnv('BETTER_AUTH_URL', AUTH_TEST_ORIGIN);
    prisma = new PrismaService();
    await prisma.onModuleInit();
  } catch (error) {
    const failures = [error, ...(await attemptAll([() => database.drop()]))];
    vi.unstubAllEnvs();
    rethrowFailures(failures);
  }
  return {
    prisma,
    close: async () => {
      let failures: unknown[];
      try {
        failures = await attemptAll([() => prisma.onApplicationShutdown(), () => database.drop()]);
      } finally {
        vi.unstubAllEnvs();
      }
      if (failures.length === 0) return;
      rethrowFailures(failures);
    },
  };
}
