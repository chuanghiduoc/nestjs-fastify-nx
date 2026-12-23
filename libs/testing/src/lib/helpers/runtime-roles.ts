import { join } from 'node:path';
import type { PostgreSqlContainer, StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { resolveWorkspaceRoot } from './deploy-test-migrations';

const SCRIPT_TARGET = '/provision-runtime-roles.sh';
const HOST_OF_THE_SCRIPT = 'postgres';
const TEST_PASSWORD = 'runtime-role-test';
const API_ROLE = 'api_user';
const WORKER_ROLE = 'worker_user';
const SCHEDULER_ROLE = 'scheduler_user';

export function withRuntimeRoleScript(container: PostgreSqlContainer): PostgreSqlContainer {
  const source = join(resolveWorkspaceRoot(), 'docker', 'postgres', 'provision-runtime-roles.sh');
  return container
    .withExtraHosts([{ host: HOST_OF_THE_SCRIPT, ipAddress: '127.0.0.1' }])
    .withCopyFilesToContainer([{ source, target: SCRIPT_TARGET }]);
}

export interface DatabaseAdministrator {
  readonly user: string;
  readonly password: string;
}

export async function provisionRuntimeRoles(
  container: StartedPostgreSqlContainer,
  database: string,
  administrator: DatabaseAdministrator = {
    user: container.getUsername(),
    password: container.getPassword(),
  },
): Promise<void> {
  const { exitCode, output } = await container.exec(['sh', SCRIPT_TARGET], {
    env: {
      POSTGRES_ADMIN_USER: administrator.user,
      POSTGRES_ADMIN_PASSWORD: administrator.password,
      POSTGRES_DB: database,
      API_DB_USER: API_ROLE,
      API_DB_PASSWORD: TEST_PASSWORD,
      WORKER_DB_USER: WORKER_ROLE,
      WORKER_DB_PASSWORD: TEST_PASSWORD,
      SCHEDULER_DB_USER: SCHEDULER_ROLE,
      SCHEDULER_DB_PASSWORD: TEST_PASSWORD,
    },
  });
  if (exitCode !== 0) throw new Error(`provision-runtime-roles.sh failed: ${output}`);
}

function roleUrl(adminDatabaseUrl: string, role: string): string {
  const url = new URL(adminDatabaseUrl);
  url.username = role;
  url.password = TEST_PASSWORD;
  return url.toString();
}

export function apiRoleUrl(adminDatabaseUrl: string): string {
  return roleUrl(adminDatabaseUrl, API_ROLE);
}

export function workerRoleUrl(adminDatabaseUrl: string): string {
  return roleUrl(adminDatabaseUrl, WORKER_ROLE);
}

export function schedulerRoleUrl(adminDatabaseUrl: string): string {
  return roleUrl(adminDatabaseUrl, SCHEDULER_ROLE);
}
