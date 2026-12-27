import { Client } from 'pg';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import { createMigratedTestDatabase, type TestDatabase } from '@nestjs-fastify-nx/testing';
import {
  startAuthTestDatabase,
  type AuthTestDatabase,
  type MigratedTestDatabase,
} from './auth-test-database';
import { AUTH_TEST_ORIGIN } from './auth-test-instance';

const ENV_KEYS = [
  'DATABASE_URL',
  'DATABASE_REPLICA_URL',
  'DB_PASSWORD_FILE',
  'DATABASE_POOL_MIN',
  'DATABASE_POOL_MAX',
  'BETTER_AUTH_URL',
] as const;

function snapshotEnv(): Record<string, string | undefined> {
  return Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
}

function databaseName(url: string): string {
  return new URL(url).pathname.slice(1);
}

async function databaseExists(url: string): Promise<boolean> {
  const server = new URL(process.env['INTEGRATION_TEMPLATE_URL'] ?? '');
  server.pathname = '/postgres';
  const client = new Client({ connectionString: server.toString() });
  await client.connect();
  try {
    const { rows } = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [
      databaseName(url),
    ]);
    return rows.length > 0;
  } finally {
    await client.end();
  }
}

describe('startAuthTestDatabase with a migrated database', () => {
  const databases: TestDatabase[] = [];
  const pendingShutdowns = new Map<PrismaService, () => Promise<void>>();

  async function migratedDatabase(): Promise<TestDatabase> {
    const database = await createMigratedTestDatabase();
    databases.push(database);
    return database;
  }

  async function start(database: MigratedTestDatabase): Promise<AuthTestDatabase> {
    const started = await startAuthTestDatabase(database);
    pendingShutdowns.set(started.prisma, () => started.prisma.onApplicationShutdown());
    return {
      prisma: started.prisma,
      close: async () => {
        try {
          await started.close();
        } finally {
          pendingShutdowns.delete(started.prisma);
        }
      },
    };
  }

  afterEach(async () => {
    vi.unstubAllEnvs();
    for (const shutdown of pendingShutdowns.values()) {
      await shutdown().catch(() => undefined);
    }
    pendingShutdowns.clear();
    const remaining = databases.splice(0);
    for (const database of remaining) await database.drop().catch(() => undefined);
  });

  it('connects to the migrated database, drops it on close and restores the environment after', async () => {
    const before = snapshotEnv();
    const real = await migratedDatabase();
    let envDuringDrop: Record<string, string | undefined> | undefined;
    const database: MigratedTestDatabase = {
      url: real.url,
      drop: async () => {
        envDuringDrop = snapshotEnv();
        await real.drop();
      },
    };

    const started = await start(database);

    expect(started.prisma).toBeInstanceOf(PrismaService);
    expect(snapshotEnv()).toMatchObject({
      DATABASE_URL: real.url,
      DATABASE_REPLICA_URL: undefined,
      DB_PASSWORD_FILE: undefined,
      DATABASE_POOL_MIN: '0',
      DATABASE_POOL_MAX: '2',
      BETTER_AUTH_URL: AUTH_TEST_ORIGIN,
    });
    const rows = await started.prisma.db.query(
      started.prisma.db.raw.sql`
      SELECT current_database() AS name`
        .returnsRow({ name: 'pg/text@1' })
        .build(),
    );
    expect(rows[0]?.name).toBe(databaseName(real.url));
    await started.close();

    expect(envDuringDrop).toMatchObject({
      DATABASE_URL: real.url,
      BETTER_AUTH_URL: AUTH_TEST_ORIGIN,
    });
    expect(snapshotEnv()).toEqual(before);
    expect(await databaseExists(real.url)).toBe(false);
  });

  it('rethrows a drop failure unchanged after shutdown and restores the environment', async () => {
    const before = snapshotEnv();
    const real = await migratedDatabase();
    const dropError = new Error(`drop failed for ${real.url}`);
    let drops = 0;
    let envDuringDrop: Record<string, string | undefined> | undefined;
    const database: MigratedTestDatabase = {
      url: real.url,
      drop: async () => {
        drops += 1;
        envDuringDrop = snapshotEnv();
        await real.drop();
        throw dropError;
      },
    };

    const started = await start(database);
    await expect(started.close()).rejects.toBe(dropError);

    expect(drops).toBe(1);
    expect(envDuringDrop).toMatchObject({ DATABASE_URL: real.url });
    expect(snapshotEnv()).toEqual(before);
    expect(await databaseExists(real.url)).toBe(false);
  });

  it('rethrows a setup failure unchanged and drops the created database', async () => {
    const before = snapshotEnv();
    const real = await migratedDatabase();
    const missingUrl = '';
    let drops = 0;
    let envDuringDrop: Record<string, string | undefined> | undefined;
    const database: MigratedTestDatabase = {
      url: missingUrl,
      drop: async () => {
        drops += 1;
        envDuringDrop = snapshotEnv();
        await real.drop();
      },
    };

    let thrown: unknown;
    try {
      await start(database);
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(Error);
    expect(thrown).not.toBeInstanceOf(AggregateError);
    expect((thrown as Error).message).toBe('DATABASE_URL is required');
    expect(drops).toBe(1);
    expect(envDuringDrop).toMatchObject({ DATABASE_URL: missingUrl });
    expect(snapshotEnv()).toEqual(before);
    expect(await databaseExists(real.url)).toBe(false);
  });

  it('keeps the setup failure first when dropping the failed setup database also fails', async () => {
    const before = snapshotEnv();
    const real = await migratedDatabase();
    const missingUrl = '';
    const dropError = new Error('drop failed during setup');
    let drops = 0;
    let envDuringDrop: Record<string, string | undefined> | undefined;
    const database: MigratedTestDatabase = {
      url: missingUrl,
      drop: async () => {
        drops += 1;
        envDuringDrop = snapshotEnv();
        await real.drop();
        throw dropError;
      },
    };

    let thrown: unknown;
    try {
      await start(database);
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(AggregateError);
    const aggregate = thrown as AggregateError;
    expect(aggregate.errors).toHaveLength(2);
    expect(aggregate.errors[0]).toBeInstanceOf(Error);
    expect(aggregate.errors[0]).not.toBe(dropError);
    expect((aggregate.errors[0] as Error).message).toBe('DATABASE_URL is required');
    expect(aggregate.errors[1]).toBe(dropError);
    expect(aggregate.message).not.toContain(real.url);
    expect(aggregate.message).not.toContain('drop failed');
    expect(drops).toBe(1);
    expect(envDuringDrop).toMatchObject({ DATABASE_URL: missingUrl });
    expect(snapshotEnv()).toEqual(before);
    expect(await databaseExists(real.url)).toBe(false);
  });
});
