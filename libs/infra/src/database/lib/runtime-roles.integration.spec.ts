import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client } from 'pg';
import { createMigratedTestDatabase, type TestDatabase } from '@nestjs-fastify-nx/testing';

describe('the database roles of the apps (integration)', () => {
  let database: TestDatabase;
  let owner: Client;

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    owner = new Client({ connectionString: database.url });
    await owner.connect();
  }, 120_000);

  afterAll(async () => {
    await owner?.end();
    await database?.drop();
  });

  async function storedSettings(prefix: string): Promise<string[]> {
    const { rows } = await owner.query<{ line: string }>(
      `SELECT DISTINCT concat_ws(' ', role.rolname, setting) AS line
         FROM pg_db_role_setting AS stored
         LEFT JOIN pg_roles AS role ON role.oid = stored.setrole
        CROSS JOIN unnest(stored.setconfig) AS setting
        WHERE starts_with(setting, $1)
        ORDER BY 1`,
      [prefix],
    );
    return rows.map(({ line }) => line);
  }

  it.each([
    ['users', 'email'],
    ['sessions', 'token'],
    ['organization_deletions', 'tokenHash'],
    ['verifications', 'identifier'],
    ['verifications', 'value'],
    ['members', 'userId'],
  ])('keep %s.%s from the scheduler', async (table, column) => {
    const { rows } = await owner.query<{ allowed: boolean }>(
      "SELECT has_column_privilege('scheduler_user', $1, $2, 'SELECT') AS allowed",
      [table, column],
    );

    expect(rows).toEqual([{ allowed: false }]);
  });

  it('let the worker read and update files, and nothing else', async () => {
    const { rows } = await owner.query<{ grant: string }>(
      `SELECT table_name || ' ' || privilege_type AS grant
         FROM information_schema.role_table_grants
        WHERE grantee = 'worker_user' AND table_schema = 'public'
        ORDER BY 1`,
    );

    expect(rows.map(({ grant }) => grant)).toEqual(['stored_files SELECT', 'stored_files UPDATE']);
  });

  it('keep a table of a later migration from the scheduler', async () => {
    await owner.query('CREATE TABLE later_secrets (value text)');

    const { rows } = await owner.query<{ allowed: boolean }>(
      "SELECT has_table_privilege('scheduler_user', 'later_secrets', 'SELECT') AS allowed",
    );

    expect(rows).toEqual([{ allowed: false }]);
  });

  it('end a transaction whose client is gone', async () => {
    expect(await storedSettings('idle_in_transaction_session_timeout')).toEqual([
      'api_user idle_in_transaction_session_timeout=40s',
      'scheduler_user idle_in_transaction_session_timeout=40s',
      'worker_user idle_in_transaction_session_timeout=40s',
    ]);
    expect(await storedSettings('tcp_keepalives')).toEqual([
      'tcp_keepalives_count=3',
      'tcp_keepalives_idle=30',
      'tcp_keepalives_interval=10',
    ]);
  });
});
