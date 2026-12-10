import { randomUUID } from 'node:crypto';
import { Client } from 'pg';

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

export async function withServerClient<T>(
  serverUrl: URL,
  run: (client: Client) => Promise<T>,
): Promise<T> {
  const client = new Client({ connectionString: databaseUrl(serverUrl, 'postgres') });
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end();
  }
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
      await new Promise((resolve) => setTimeout(resolve, CLONE_RETRY_DELAY_MS));
    }
  }
}

async function openTestDatabase(statementFor: (name: string) => string): Promise<TestDatabase> {
  const server = templateUrl();
  const name = `it_${randomUUID().replaceAll('-', '')}`;
  await createDatabase(server, statementFor(name));
  return {
    url: databaseUrl(server, name),
    drop: async () => {
      await withServerClient(server, (client) =>
        client.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`),
      );
    },
  };
}

export function createMigratedTestDatabase(): Promise<TestDatabase> {
  const template = templateUrl().pathname.slice(1);
  return openTestDatabase((name) => `CREATE DATABASE "${name}" TEMPLATE "${template}"`);
}

export function createEmptyTestDatabase(): Promise<TestDatabase> {
  return openTestDatabase((name) => `CREATE DATABASE "${name}" TEMPLATE template0`);
}
