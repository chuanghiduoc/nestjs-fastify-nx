import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { withDatabase, type SqlRunner } from './sql-runner';

export const TEMPLATE_URL_ENV = 'INTEGRATION_TEMPLATE_URL';

const CLONE_ATTEMPTS = 20;
const CLONE_RETRY_DELAY_MS = 100;
const SOURCE_DATABASE_IN_USE = '55006';

export interface TestDatabase {
  readonly url: string;
  drop(): Promise<void>;
}

function templateUrl(): URL {
  const raw = process.env[TEMPLATE_URL_ENV];
  if (!raw) {
    throw new Error(
      `${TEMPLATE_URL_ENV} is not set: run integration specs through \`nx test <project> -- integration\`, which starts the shared database`,
    );
  }
  return new URL(raw);
}

export function databaseUrl(serverUrl: URL, name: string): string {
  const url = new URL(serverUrl);
  url.pathname = `/${name}`;
  return url.toString();
}

export function withServerClient<T>(
  serverUrl: URL,
  run: (client: SqlRunner) => Promise<T>,
): Promise<T> {
  return withDatabase(databaseUrl(serverUrl, 'postgres'), run);
}

function isSourceInUse(error: unknown): boolean {
  return (error as { code?: string }).code === SOURCE_DATABASE_IN_USE;
}

async function createDatabase(serverUrl: URL, statement: string): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await withServerClient(serverUrl, (client) => client.query(statement));
      return;
    } catch (error) {
      if (!isSourceInUse(error) || attempt >= CLONE_ATTEMPTS) throw error;
      await sleep(CLONE_RETRY_DELAY_MS);
    }
  }
}

export async function createMigratedTestDatabase(): Promise<TestDatabase> {
  const server = templateUrl();
  const name = `it_${randomUUID().replaceAll('-', '')}`;
  const template = server.pathname.slice(1);
  await createDatabase(server, `CREATE DATABASE "${name}" TEMPLATE "${template}"`);
  return {
    url: databaseUrl(server, name),
    drop: async () => {
      await withServerClient(server, (client) =>
        client.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`),
      );
    },
  };
}
