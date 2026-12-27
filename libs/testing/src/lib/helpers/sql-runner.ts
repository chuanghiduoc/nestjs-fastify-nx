import { Client, type QueryResult, type QueryResultRow } from 'pg';

export interface SqlRunner {
  query<R extends QueryResultRow>(text: string, values?: unknown[]): Promise<QueryResult<R>>;
}

export async function withDatabase<T>(
  databaseUrl: string,
  run: (db: SqlRunner) => Promise<T>,
): Promise<T> {
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end();
  }
}
