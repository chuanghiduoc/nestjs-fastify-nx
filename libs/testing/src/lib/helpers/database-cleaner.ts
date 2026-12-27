import { withDatabase, type SqlRunner } from './sql-runner';

const TRUNCATE_ALL = `
  SELECT 'TRUNCATE TABLE ' || string_agg(format('%I', tablename), ', ') || ' RESTART IDENTITY CASCADE'
         AS statement
    FROM pg_tables
   WHERE schemaname = 'public'`;

export async function truncateAll(db: SqlRunner): Promise<void> {
  const { rows } = await db.query<{ statement: string | null }>(TRUNCATE_ALL);
  const statement = rows[0]?.statement;
  if (statement) await db.query(statement);
}

export class DatabaseCleaner {
  constructor(private readonly databaseUrl: string) {}

  truncateAll(): Promise<void> {
    return withDatabase(this.databaseUrl, truncateAll);
  }
}
