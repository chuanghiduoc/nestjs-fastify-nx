import { randomUUID } from 'node:crypto';
import { globSync } from 'node:fs';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { deployTestMigrations } from './helpers/deploy-test-migrations';
import { provisionRlsRole } from './helpers/rls-role';
import { provisionRuntimeRoles, withRuntimeRoleScript } from './helpers/runtime-roles';
import { TEMPLATE_URL_ENV, databaseUrl, withServerClient } from './helpers/test-database';
import { EPHEMERAL_POSTGRES_COMMAND } from './containers/test-containers';
import { composeServiceImage } from './containers/compose-image';

const INTEGRATION_SPEC_GLOB = 'src/**/*.integration.spec.ts';

let container: StartedPostgreSqlContainer | undefined;

async function startServer(): Promise<StartedPostgreSqlContainer> {
  const image = composeServiceImage('postgres');
  return withRuntimeRoleScript(
    new PostgreSqlContainer(image).withCommand(EPHEMERAL_POSTGRES_COMMAND),
  ).start();
}

export async function setup(): Promise<void> {
  if (globSync(INTEGRATION_SPEC_GLOB).length === 0) return;
  container = await startServer();
  const server = new URL(container.getConnectionUri());
  const templateName = `it_template_${randomUUID().replaceAll('-', '')}`;
  await withServerClient(server, (client) => client.query(`CREATE DATABASE "${templateName}"`));
  const url = databaseUrl(server, templateName);
  deployTestMigrations(url);
  await provisionRlsRole(url);
  await provisionRuntimeRoles(container, templateName);
  process.env[TEMPLATE_URL_ENV] = url;
  process.env['DATABASE_REPLICA_URL'] = '';
}

export async function teardown(): Promise<void> {
  await container?.stop();
}
