# PgBouncer opt-in overlay

A connection pooler in transaction mode. Use it when the apps need more connections than PostgreSQL allows
(100 by default):

```text
(API_REPLICAS + WORKER_REPLICAS + SCHEDULER_REPLICAS) × DATABASE_POOL_MAX > max_connections
```

The overlay pools the api and the scheduler. The worker connects directly to PostgreSQL.

## When to use each option

| Option                      | When                                                                                      |
| --------------------------- | ----------------------------------------------------------------------------------------- |
| Direct connection (default) | `replicas × pool_max ≤ 80`                                                                |
| This overlay                | More than 80, and an uptime SLO below 99.9%                                               |
| HA pgbouncer                | An SLO of 99.9% or more: [`pgbouncer-ha`](../pgbouncer-ha/README.md)                      |
| RDS Proxy, Supavisor        | A managed database: see [Connection pooling](../../docs/deployment.md#connection-pooling) |

## Quick start

Create `.env` with `cp .env.example .env && ./scripts/gen-env.sh`. For production, run
`./scripts/gen-env.sh --prod` and use `docker/compose.prod.yml` in place of `docker/compose.dev.yml`.

```bash
docker compose --env-file .env \
  -f docker/compose.yml \
  -f docker/compose.dev.yml \
  -f examples/pgbouncer/compose.pgbouncer.yml \
  up -d
```

To validate the files first, replace `up -d` with `config --quiet`. It must exit 0 without output.

Check that the connections stay at 35 or less for each role (30 + 5 reserve):

```bash
docker exec -it <postgres-container> \
  psql -U postgres -c "SELECT usename, count(*) FROM pg_stat_activity GROUP BY 1;"
```

## Database roles

The api connects as `API_DB_USER` and the scheduler as `SCHEDULER_DB_USER`. The pooler refuses all other users.
Do not put `POSTGRES_USER` in an application URL: a superuser bypasses row-level security, so one tenant could
read the data of another.

The image parses the passwords from a URL list. Use only letters, digits, `-` and `_`. `gen-env.sh` obeys this
rule.

## Environment variables

| Variable                    | Default | Description                                                                                 |
| --------------------------- | ------- | ------------------------------------------------------------------------------------------- |
| `PGBOUNCER_POOL_SIZE`       | `30`    | Server connections to PostgreSQL, for each role                                             |
| `PGBOUNCER_MAX_CLIENT_CONN` | `500`   | Client connections to pgbouncer                                                             |
| `PGBOUNCER_QUERY_TIMEOUT`   | `30`    | Query limit in seconds. It replaces `DATABASE_STATEMENT_TIMEOUT_MS`, which the pooler drops |

The overlay sets `DATABASE_URL` and `DATABASE_DIRECT_URL` for the api and the scheduler. To run the Prisma CLI on
the host, set the direct URL in `.env`:

```bash
DATABASE_DIRECT_URL=postgresql://postgres:postgres@localhost:5432/nestjs_db
```

## Pool sizing formula

```text
PGBOUNCER_POOL_SIZE ≥ (API_REPLICAS + SCHEDULER_REPLICAS) × DATABASE_POOL_MAX
```

This is an upper bound, because each role has its own pool. With `DATABASE_POOL_MAX=5` and one scheduler, 5 api
replicas need 30, and 10 need 55.

`max_connections` must also hold the reserve pool (5), `WORKER_REPLICAS × DATABASE_POOL_MAX`, and 5–10
connections for administration.

## Transaction mode

These features do not work through the pooler:

- `pg_advisory_lock` / `pg_advisory_unlock`
- `LISTEN` / `NOTIFY`
- `SET`. `SET LOCAL` is safe, because it ends with the transaction
- Temporary tables

If code needs one of them, connect through `DATABASE_DIRECT_URL`, or set `POOL_MODE: session` on the `pgbouncer`
service.

`MAX_PREPARED_STATEMENTS: 200` makes prepared statements work. It needs PgBouncer 1.21 or later.

The overlay does not mount `pgbouncer.ini`. That file is a reference for an installation without the overlay.

For faults, see [Troubleshooting](../../docs/troubleshooting.md#pgbouncer-connection-pooler).
