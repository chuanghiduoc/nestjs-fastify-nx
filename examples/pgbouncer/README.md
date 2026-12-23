# PgBouncer opt-in overlay

Transaction-mode connection pooler as a compose overlay. Use this when your
connection count exceeds Postgres `max_connections`:

```text
(API_REPLICAS + WORKER_REPLICAS + SCHEDULER_REPLICAS) × DATABASE_POOL_MAX > max_connections
```

The default Postgres install allows 100 connections. With `DATABASE_POOL_MAX=20`
and `API_REPLICAS=3` (plus one worker and one scheduler) you need 100 server connections — already at the limit.
PgBouncer caps backend connections at `default_pool_size=30` regardless of how
many app replicas are running.

> **Note**: This overlay does not route the worker through the pooler. Each worker replica opens up
> to `DATABASE_POOL_MAX` connections directly to Postgres. Count them in `max_connections`, not in
> `default_pool_size`.

## When to use each option

| Option                          | When                                           | Config                                                                                 |
| ------------------------------- | ---------------------------------------------- | -------------------------------------------------------------------------------------- |
| Direct connection (default)     | `replicas × pool_max ≤ 80`                     | No overlay needed                                                                      |
| This overlay (single pgbouncer) | `replicas × pool_max > 80`, uptime SLO < 99.9% | This file                                                                              |
| HA pgbouncer                    | 99.9% uptime SLO required                      | `examples/pgbouncer-ha/`                                                               |
| AWS RDS Proxy                   | AWS-managed infra                              | Set `DATABASE_URL` to proxy endpoint; set `DATABASE_DIRECT_URL` to direct RDS endpoint |
| Supabase Supavisor              | Supabase-hosted                                | Same pattern as RDS Proxy                                                              |

## Quick start (dev / staging)

```bash
# 1. Copy and configure your environment
cp .env.example .env
./scripts/gen-env.sh
# The overlay sets DATABASE_URL and DATABASE_DIRECT_URL for api and scheduler.

# 2. Start the full stack with pgbouncer
docker compose --env-file .env \
  -f docker/compose.yml \
  -f docker/compose.dev.yml \
  -f examples/pgbouncer/compose.pgbouncer.yml \
  up -d

# 3. Verify pgbouncer is healthy
docker compose ps pgbouncer
# Expected: "healthy"

# 4. Confirm backend connection count stays bounded
docker exec -it <postgres-container> \
  psql -U postgres -c "SELECT usename, count(*) FROM pg_stat_activity GROUP BY 1;"
# Should stay ≤ 35 for each role (default_pool_size=30 + reserve_pool_size=5)
# regardless of API_REPLICAS.
```

## Production deployment

Use the same overlay with the production base file. Run `./scripts/gen-env.sh --prod` first.

```bash
docker compose --env-file .env \
  -f docker/compose.yml \
  -f docker/compose.prod.yml \
  -f examples/pgbouncer/compose.pgbouncer.yml \
  up -d
```

## Database roles

The overlay keeps the least-privilege roles. The api connects as `API_DB_USER` and the scheduler as
`SCHEDULER_DB_USER`. The pooler holds only these two credentials and refuses all other users,
which includes the schema owner. Do not put `POSTGRES_USER` in an application URL: a superuser
bypasses row-level security, so one tenant could read the data of another tenant.

The two passwords go into a URL list that the image parses with simple text tools. Use only letters,
digits, `-` and `_` in them. `gen-env.sh` generates passwords that obey this rule.

## Environment variables

| Variable                    | Default   | Description                                                              |
| --------------------------- | --------- | ------------------------------------------------------------------------ |
| `PGBOUNCER_POOL_SIZE`       | `30`      | Max server-side connections to Postgres                                  |
| `PGBOUNCER_MAX_CLIENT_CONN` | `500`     | Max simultaneous client connections to pgbouncer                         |
| `PGBOUNCER_QUERY_TIMEOUT`   | `30`      | Query limit in seconds. The pooler drops `DATABASE_STATEMENT_TIMEOUT_MS` |
| `DATABASE_DIRECT_URL`       | _(unset)_ | Direct Postgres URL for Prisma CLI and migrations                        |

Set `DATABASE_DIRECT_URL` in your `.env` when running `prisma migrate dev` locally
against a stack that is already using this overlay:

```bash
DATABASE_DIRECT_URL=postgresql://postgres:postgres@localhost:5432/nestjs_db
```

## Pool sizing formula

```text
required_server_conns = (API_REPLICAS + SCHEDULER_REPLICAS) × DATABASE_POOL_MAX
```

`default_pool_size` applies to each role (api, scheduler) separately, so this value is an upper bound. It must be ≥ `required_server_conns`. `reserve_pool_size=5` adds
a burst buffer on top. Keep `default_pool_size + reserve_pool_size` well below
Postgres `max_connections` (leave at least 5–10 connections for `psql` admin access
and replication slots, plus `WORKER_REPLICAS × DATABASE_POOL_MAX` for the workers).

Example for `API_REPLICAS=5`, `DATABASE_POOL_MAX=5`:

```text
required = (5 + 1) × 5 = 30   ← fits within default_pool_size=30
```

Example for `API_REPLICAS=10`, `DATABASE_POOL_MAX=5`:

```text
required = (10 + 1) × 5 = 55   ← raise PGBOUNCER_POOL_SIZE=55 or lower DATABASE_POOL_MAX
```

## Prepared statements

`MAX_PREPARED_STATEMENTS: 200` in `compose.pgbouncer.yml` enables Prisma's statement cache
in transaction mode (requires PgBouncer ≥ 1.21, satisfied by `edoburu/pgbouncer:v1.26.1-p0`).

If you see `ERROR: prepared statement "..." does not exist`, verify:

1. You are running `edoburu/pgbouncer:v1.26.1-p0` or newer.
2. `MAX_PREPARED_STATEMENTS` is set in the environment of the `pgbouncer` service.
3. You are not connecting with `?prepared_statements=false` in the connection string.

## Incompatible Postgres features (transaction mode)

The following features require a persistent server connection and **cannot be used
through a transaction-mode pooler**:

- `pg_advisory_lock` / `pg_advisory_unlock`
- `LISTEN` / `NOTIFY`
- `SET` (session parameters). `SET LOCAL` is safe, because it ends with the transaction
- Temporary tables

If any code path requires these, either connect via `DATABASE_DIRECT_URL` (bypassing
pgbouncer) or set `POOL_MODE: session` in the environment of the `pgbouncer` service.

The compose overlay configures PgBouncer through environment variables and does not mount
`pgbouncer.ini`. That file is a reference for an installation without the overlay.

## Validating the compose config

```bash
docker compose \
  --env-file .env \
  -f docker/compose.yml \
  -f docker/compose.dev.yml \
  -f examples/pgbouncer/compose.pgbouncer.yml \
  config --quiet
# Must exit 0 with no output — confirms YAML is valid and all
# variable references resolve before a live deploy.
```
