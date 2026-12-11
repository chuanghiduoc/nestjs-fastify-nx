import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMigratedTestDatabase, type TestDatabase } from '@nestjs-fastify-nx/testing';

describe('schema under a session timezone that is not utc', () => {
  let database: TestDatabase;
  let client: Client;

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    client = new Client({ connectionString: database.url });
    await client.connect();
    await client.query(`SET timezone TO 'America/New_York'`);
  }, 90_000);

  afterAll(async () => {
    await client?.end();
    await database?.drop();
  });

  it('stores every point in time with its offset', async () => {
    const { rows } = await client.query(
      `SELECT table_name, column_name FROM information_schema.columns
        WHERE table_schema = 'public' AND data_type = 'timestamp without time zone'
          AND table_name <> '_prisma_migrations'`,
    );

    expect(rows).toEqual([]);
  });

  it('creates audit partitions on utc month boundaries', async () => {
    await client.query(`SELECT ensure_audit_log_partition('2031-03-15T00:00:00Z')`);

    await client.query(`SET timezone TO 'UTC'`);
    const { rows } = await client.query(
      `SELECT pg_get_expr(relpartbound, oid) AS bound FROM pg_class WHERE relname = 'audit_logs_2031_03'`,
    );
    await client.query(`SET timezone TO 'America/New_York'`);
    expect(rows).toEqual([
      { bound: `FOR VALUES FROM ('2031-03-01 00:00:00+00') TO ('2031-04-01 00:00:00+00')` },
    ]);
  });

  it('stamps a status change with the current instant', async () => {
    await client.query(
      `INSERT INTO users (name, email, "updatedAt") VALUES ('A', 'a@tz.test', NOW())`,
    );

    const { rows } = await client.query(
      `UPDATE users SET status = 'BANNED'
       RETURNING abs(extract(epoch FROM NOW() - "statusChangedAt"))::float AS drift`,
    );

    expect(rows[0].drift).toBeLessThan(1);
  });
});
