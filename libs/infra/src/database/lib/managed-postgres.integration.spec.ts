import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  apiRoleUrl,
  composeServiceImage,
  deployTestMigrations,
  provisionRuntimeRoles,
  schedulerRoleUrl,
  verifyTestDatabase,
  withRuntimeRoleScript,
  workerRoleUrl,
} from '@nestjs-fastify-nx/testing';

const ADMINISTRATOR = { user: 'managed_admin', password: 'managed-admin-test' };

describe('PostgreSQL whose administrator is not a superuser (integration)', () => {
  let server: StartedPostgreSqlContainer;

  beforeAll(async () => {
    server = await withRuntimeRoleScript(new PostgreSqlContainer(composeServiceImage('postgres')))
      .withCommand([
        'postgres',
        '-c',
        'shared_preload_libraries=pg_stat_statements',
        '-c',
        'fsync=off',
      ])
      .start();
    await query(
      server.getConnectionUri(),
      `CREATE ROLE ${ADMINISTRATOR.user} LOGIN CREATEDB CREATEROLE
         PASSWORD '${ADMINISTRATOR.password}' IN ROLE pg_monitor`,
    );
  }, 120_000);

  afterAll(async () => {
    await server?.stop();
  });

  async function query<Row extends object>(url: string, sql: string): Promise<Row[]> {
    const client = new Client({ connectionString: url });
    await client.connect();
    try {
      const { rows } = await client.query<Row>(sql);
      return rows;
    } finally {
      await client.end();
    }
  }

  function urlOf(database: string): string {
    const url = new URL(server.getConnectionUri());
    url.pathname = `/${database}`;
    return url.toString();
  }

  async function createManagedDatabase(name: string): Promise<string> {
    await query(server.getConnectionUri(), `CREATE DATABASE ${name} OWNER ${ADMINISTRATOR.user}`);
    const url = new URL(urlOf(name));
    url.username = ADMINISTRATOR.user;
    url.password = ADMINISTRATOR.password;
    return url.toString();
  }

  it('applies the migrations when the provider registered pg_stat_statements', async () => {
    const url = await createManagedDatabase('registered');
    await query(urlOf('registered'), 'CREATE EXTENSION pg_stat_statements');

    expect(() => deployTestMigrations(url)).not.toThrow();
  });

  it('provisions roles that see the organizations their work needs', async () => {
    const url = await createManagedDatabase('roles');
    deployTestMigrations(url);
    await provisionRuntimeRoles(server, 'roles', ADMINISTRATOR);
    await provisionRuntimeRoles(server, 'roles', ADMINISTRATOR);
    await query(
      url,
      `INSERT INTO stored_files (id, "organizationId", "userId", "sourceKey", key, bucket,
                                 "contentType", size, etag, "updatedAt")
       SELECT uuidv7(), uuidv7(), uuidv7(), 's' || n, 'k' || n, 'b', 'image/png', 1, 'e', NOW()
         FROM generate_series(1, 2) AS n`,
    );

    const visible = await Promise.all(
      [apiRoleUrl(url), workerRoleUrl(url), schedulerRoleUrl(url)].map((role) =>
        query(role, 'SELECT count(*)::int AS files FROM stored_files'),
      ),
    );

    expect(visible.flat()).toEqual([{ files: 0 }, { files: 0 }, { files: 2 }]);
  }, 120_000);

  it('still matches the contract after the roles are provisioned', async () => {
    const url = await createManagedDatabase('verified');
    deployTestMigrations(url);
    await provisionRuntimeRoles(server, 'verified', ADMINISTRATOR);

    expect(() => verifyTestDatabase(url)).not.toThrow();
  });

  it('takes away what an older version of the script gave', async () => {
    const url = await createManagedDatabase('upgraded');
    deployTestMigrations(url);
    await provisionRuntimeRoles(server, 'upgraded');
    await query(
      urlOf('upgraded'),
      `ALTER ROLE scheduler_user BYPASSRLS;
       GRANT SELECT ON users TO scheduler_user;
       GRANT INSERT, DELETE ON stored_files TO worker_user`,
    );

    await provisionRuntimeRoles(server, 'upgraded');

    await expect(
      query(
        urlOf('upgraded'),
        `SELECT rolbypassrls AS bypasses,
                has_column_privilege('scheduler_user', 'users', 'email', 'SELECT') AS email,
                has_table_privilege('worker_user', 'stored_files', 'INSERT, DELETE') AS files
           FROM pg_roles WHERE rolname = 'scheduler_user'`,
      ),
    ).resolves.toEqual([{ bypasses: false, email: false, files: false }]);
  });
});
