import {
  apiRoleUrl,
  createTestContainers,
  deployTestMigrations,
  provisionRuntimeRoles,
} from '@nestjs-fastify-nx/testing';
import type { TestContainers } from '@nestjs-fastify-nx/testing';

// Vitest calls both hooks on one module instance, so module scope carries the handle across.
let containers: TestContainers | undefined;

async function stopContainers(): Promise<void> {
  await containers?.teardown().catch(() => undefined);
  containers = undefined;
}

const DISPOSABLE_DATABASE_NAME = /(^|[_-])(test|e2e)([_-]|$)/i;

function assertDisposableDatabase(databaseUrl: string): void {
  const name = decodeURIComponent(new URL(databaseUrl).pathname.slice(1));
  if (DISPOSABLE_DATABASE_NAME.test(name)) return;
  throw new Error(
    `E2E_ADMIN_DATABASE_URL points to the database "${name}". The suite deletes all rows. Use a database with "test" or "e2e" in its name.`,
  );
}

export async function setup(): Promise<void> {
  const externalDbUrl = process.env['E2E_DATABASE_URL'];
  const externalAdminDbUrl = process.env['E2E_ADMIN_DATABASE_URL'];
  const externalRedisHost = process.env['E2E_REDIS_HOST'];
  const externalRedisPort = process.env['E2E_REDIS_PORT'];
  const externalValues = [externalDbUrl, externalAdminDbUrl, externalRedisHost, externalRedisPort];
  if (externalValues.some(Boolean) && !externalValues.every(Boolean)) {
    throw new Error(
      'E2E_DATABASE_URL (api_user of provision-runtime-roles.sh), E2E_ADMIN_DATABASE_URL (owner), E2E_REDIS_HOST and E2E_REDIS_PORT must be provided together',
    );
  }

  if (externalDbUrl && externalAdminDbUrl && externalRedisHost && externalRedisPort) {
    assertDisposableDatabase(externalAdminDbUrl);
    deployTestMigrations(externalAdminDbUrl);
    configureTestEnvironment(
      externalDbUrl,
      externalRedisHost,
      externalRedisPort,
      externalAdminDbUrl,
    );
    return;
  }

  containers = await createTestContainers();

  // Stop containers on SIGINT/SIGTERM (CI cancel, Ctrl-C) so Docker resources
  // are not leaked when Vitest's teardown export is bypassed by process kill.
  const handleSignal = (): void => {
    void stopContainers().finally(() => process.exit(0));
  };
  process.once('SIGINT', handleSignal);
  process.once('SIGTERM', handleSignal);

  const dbUrl = containers.postgres.getConnectionUri();

  // Run migrations once against the shared container. Any failure here means
  // every subsequent spec will time out against a broken schema — exit loud
  // immediately rather than letting Vitest proceed with phantom timeouts.
  try {
    deployTestMigrations(dbUrl);
  } catch (err) {
    console.error('prisma migrate deploy failed — aborting e2e run', err);
    await stopContainers();
    process.exit(1);
  }

  // The app connects as a NOBYPASSRLS role, not the container superuser, so every
  // e2e request exercises row-level security exactly as production does. Migrations
  // above still run as the owner.
  try {
    await provisionRuntimeRoles(containers.postgres, containers.postgres.getDatabase());
  } catch (err) {
    console.error('failed to provision the runtime roles — aborting e2e run', err);
    await stopContainers();
    process.exit(1);
  }

  configureTestEnvironment(
    apiRoleUrl(dbUrl),
    containers.redis.getHost(),
    String(containers.redis.getFirstMappedPort()),
    dbUrl,
  );
}

function configureTestEnvironment(
  dbUrl: string,
  redisHost: string,
  redisPort: string,
  adminDbUrl: string,
): void {
  // Forked workers inherit env from global setup, so every module-init read sees test endpoints.
  process.env['DATABASE_URL'] = dbUrl;
  process.env['DATABASE_REPLICA_URL'] = '';
  process.env['E2E_DATABASE_URL'] = dbUrl;
  // Owner connection for assertions about rows the request-scoped RLS role cannot see.
  process.env['E2E_ADMIN_DATABASE_URL'] = adminDbUrl;
  process.env['E2E_REDIS_HOST'] = redisHost;
  process.env['E2E_REDIS_PORT'] = redisPort;
  process.env['REDIS_CACHE_HOST'] = redisHost;
  process.env['REDIS_CACHE_PORT'] = redisPort;
  process.env['REDIS_QUEUE_HOST'] = redisHost;
  process.env['REDIS_QUEUE_PORT'] = redisPort;
  delete process.env['REDIS_CACHE_PASSWORD'];
  delete process.env['REDIS_QUEUE_PASSWORD'];
}

export async function teardown(): Promise<void> {
  await stopContainers();
}
