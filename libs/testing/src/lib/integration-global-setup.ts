import { randomUUID } from 'node:crypto';
import { globSync } from 'node:fs';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { deployTestMigrations } from './helpers/deploy-test-migrations';
import { provisionRuntimeRoles } from './helpers/runtime-roles';
import { TEMPLATE_URL_ENV, databaseUrl, withServerClient } from './helpers/test-database';
import { ephemeralPostgres } from './containers/test-containers';

const INTEGRATION_SPEC_GLOB = 'src/**/*.integration.spec.ts';

let container: StartedPostgreSqlContainer | undefined;

export async function setup(): Promise<void> {
  if (globSync(INTEGRATION_SPEC_GLOB).length === 0) return;
  container = await ephemeralPostgres().start();
  const server = new URL(container.getConnectionUri());
  const templateName = `it_template_${randomUUID().replaceAll('-', '')}`;
  await withServerClient(server, (client) => client.query(`CREATE DATABASE "${templateName}"`));
  const url = databaseUrl(server, templateName);
  deployTestMigrations(url);
  await provisionRuntimeRoles(container, templateName);
  process.env[TEMPLATE_URL_ENV] = url;
  process.env['DATABASE_REPLICA_URL'] = '';
}

export async function teardown(): Promise<void> {
  await container?.stop();
}
