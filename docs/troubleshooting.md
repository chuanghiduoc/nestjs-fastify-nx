# Troubleshooting

`docker compose` needs the `--env-file` and `-f` options of your stack. For production incidents, start with
the [Runbook](./runbook.md).

## Local development

### `nx sync` reports drift after every command

A project file moved or a dependency was added. Run `pnpm nx sync` once and commit the result.

### Vitest cannot find tests in a new folder module

A folder in `libs/modules` or `libs/infra` has no project and no config of its own: the one
`vitest.config.mts` of the group finds `src/<folder>/**/*.spec.ts`. If a new standalone lib has no `test`
target, check that its `vitest.config.mts` exists, then run `pnpm nx reset`. The include and exclude globs are
in `vitest.shared.ts`.

### `cannot find module '@nestjs-fastify-nx/...'` after a fresh checkout

Run `pnpm install && pnpm db:generate && pnpm nx sync`. Imports resolve through pnpm workspace links, so a new
lib needs `pnpm install`. The Prisma contract in `libs/infra/src/database/generated/prisma` is gitignored, and
`postinstall` generates it.

### Nx marks a build/typecheck "flaky", or `tsc` errors with TS6305 / EPERM

**Cause:** On Windows, the Nx daemon and Windows Defender lock files in `.nx/` and `dist/out-tsc/` while
parallel tasks use them. It is not a code error.

```bash
pnpm nx daemon --stop   # release the file locks
pnpm nx reset           # clear the cache and the flaky history
pnpm nx affected -t lint typecheck test build
```

To prevent it, exclude the workspace folder from the real-time scan of Windows Defender.

**`Assertion failed: (insertion_info.second) == (true)`** with exit code 134 or 130 is a different fault: a
crash of the TypeScript 7 native compiler (`@typescript/native`) or esbuild, only on Windows. Update
`@typescript/native`, then run again:

```bash
pnpm nx run-many -t typecheck --nx-bail=false   # show the result of every project
pnpm nx run-many -t typecheck --parallel=1      # fewer native processes at the same time
```

Only a line with `error TS` is a type error.

## Database & migrations

### `foreign key constraint cannot be implemented`

**Cause:** On a development database, tables of another branch reference `users.id` with a different type.
Drop them, then migrate again:

```sql
DROP TABLE IF EXISTS sessions, accounts, verifications CASCADE;
```

## Eventing & Outbox

### Domain events hang or time out

**Symptom:** `outbox_events` rows stay pending, or the scheduler logs `Outbox dispatch` timeouts.

| Variable                     | Default | Limits                 |
| ---------------------------- | ------- | ---------------------- |
| `OUTBOX_TX_TIMEOUT_MS`       | 30 s    | The claim transaction  |
| `OUTBOX_DISPATCH_TIMEOUT_MS` | 30 s    | Each listener dispatch |

A listener that passes its limit keeps running, and the relay skips its row until it settles. After 10 times
the limit, the relay logs `Outbox listener never settled` and tries the row again.

1. Find the slow listener in the scheduler logs. Move slow work to a BullMQ job.
2. Increase `OUTBOX_DISPATCH_TIMEOUT_MS` only if a listener must take longer.
3. If the claim times out, reduce `OUTBOX_BATCH_SIZE` or increase `OUTBOX_TX_TIMEOUT_MS`.
4. For parked rows, go to [Outbox stuck](./runbook.md#1-outbox-stuck).

## BullMQ & queues

### Jobs stay in `failed` state forever

A job in `failed` is terminal: a job that BullMQ will retry is in `delayed` or `waiting`. It used all its
attempts, threw `UnrecoverableError` (a payload that breaks the contract), or stalled too often. Read its
envelope in `<queue>.dlq`, then follow [DLQ full](./runbook.md#2-dlq-full-bullmq).

### A reset, verification or invitation email never arrives

**Symptom:** The auth route answered 200, but no message arrived and the email queue holds no job.

**Cause:** The api could not add the job: the queue Redis is unreachable, or it answers `READONLY` (a replica
after a failover) or `OOM`. Better Auth hides the error of the mail callback. Only `send-verification-email`
answers 500.

**Diagnostic:** Search the api logs, or Sentry, for `Auth email was not queued`. The entry has the template and
the error code, never the recipient or the link. If it is absent, the job was queued: read the worker logs and
the DLQ.

**Resolution:** Repair the queue Redis. Nothing retries the message: the user must request it again.

### Welcome email sent twice for the same user

The job id `welcome-email__<eventId>` removes duplicates. If a duplicate still arrives, check that
`event.eventId` is the same for the same business event.

A custom job id must not contain `:`. BullMQ then throws `Custom Id cannot contain :`.

### Worker container stuck in `unhealthy`

**Cause:** `/tmp/worker-alive` is older than 60 seconds (90 in `compose.prod.yml`). A timer writes it every 30
seconds without Redis or PostgreSQL, so an old file means a blocked event loop.

Check it with `docker exec <worker> stat /tmp/worker-alive`. Find the job that computes without a pause, and
restart the container.

## PgBouncer (connection pooler)

These entries apply to the [pgbouncer overlay](../examples/pgbouncer/README.md). It reads its settings from
the environment at creation. After a change, recreate the container: a restart keeps the old values.

### `prepared statement "..." does not exist`

**Cause:** Transaction mode without prepared-statement tracking. Set `MAX_PREPARED_STATEMENTS: 200` on the
`pgbouncer` service. It needs PgBouncer 1.21 or later.

### SCRAM hash mismatch — pgbouncer cannot authenticate to Postgres

**Symptom:** The log shows `wrong password` or `SASL authentication failed`.

1. Check that `API_DB_PASSWORD` and `SCHEDULER_DB_PASSWORD` in `.env` are the values that `db-grants` applied.
2. Recreate the container. It writes `userlist.txt` again.
3. Check that the log shows `Wrote authentication credentials` two times: for the api role and for the
   scheduler role.

### Migration container hangs or `prisma db migrate` fails through pooler

**Cause:** The migration connects through pgbouncer. It needs session-scoped advisory locks, which transaction
mode does not keep. The overlay does not change the URL of the migration, so someone set it to the pooler.

**Resolution:** Point `DATABASE_URL` or `DATABASE_DIRECT_URL` of the migration at `postgres:5432`. The Prisma CLI
prefers `DATABASE_DIRECT_URL`. Check the result:

```bash
docker compose config migration | grep DATABASE_
```

### `/health/dependencies` returns 503 — pgbouncer probe failing

**Symptom:** The body shows `pgbouncer: { status: 'down' }`. The probe could not connect through `DATABASE_URL`
in 2 seconds. Without `DATABASE_DIRECT_URL`, the probe is off and returns `skipped`.

1. Check the container: `docker compose ps pgbouncer`, then `docker compose logs pgbouncer --tail 50`.
2. Check that `DATABASE_URL` of the api points at `pgbouncer:6432`.

### `remaining connection slots reserved for replication`

**Cause:** The server connections of the pooler and the direct ones of the worker exceed `max_connections`.
Lower `PGBOUNCER_POOL_SIZE` or `DATABASE_POOL_MAX`, or increase `max_connections` and restart PostgreSQL. See
[Pool sizing](../examples/pgbouncer/README.md#pool-sizing-formula).

## HA pgbouncer (2× + HAProxy)

These entries apply to the [HA overlay](../examples/pgbouncer-ha/README.md).

### HAProxy reports "no available backends"

**Symptom:** All queries fail. HAProxy logs `backend pgbouncers has no server available`.

```bash
docker compose ps pgbouncer-1 pgbouncer-2
docker compose logs pgbouncer-1 pgbouncer-2 --tail 50
docker compose exec haproxy haproxy -c -f /usr/local/etc/haproxy/haproxy.cfg
```

Correct the fault of the poolers (wrong password, PostgreSQL down). HAProxy uses a backend again after two
good checks.

Keep the TCP check. `option pgsql-check` cannot name a database, so PgBouncer refuses each probe.

### Split-brain after Postgres failover

**Symptom:** After a failover of PostgreSQL, queries fail or reach the old primary.

**Cause:** HAProxy and pgbouncer do not follow the primary. The overlay sets the host `postgres:5432` in
`DATABASE_URLS`.

**Resolution:** Change the host in `DATABASE_URLS` of `pgbouncer-1` and `pgbouncer-2`, in the URL of the worker and in
`DATABASE_DIRECT_URL` of the apps. Then recreate the containers with `docker compose up -d`. For an automatic
failover, use a managed pooler (RDS Proxy, Supavisor).

### Healthcheck flapping (backends oscillate between UP and DOWN)

**Cause:** The probe is too sensitive for the network latency. Increase `inter`, `rise` and `fall` in
`haproxy.cfg`:

```haproxy
server pgb1 pgbouncer-1:6432 check inter 3s rise 3 fall 5
server pgb2 pgbouncer-2:6432 check inter 3s rise 3 fall 5
```

Then run `docker compose up -d --force-recreate haproxy`.

### Stale connection surge after failover

A short rise in latency and `connection reset` errors is normal when a pgbouncer stops or comes back. The pool
of each app connects again on the next query. No action is necessary.

## Production deployment

### `compose.prod.yml` refuses to start because an image digest is missing

Production runs only images with a digest. Set both values in `.env`, and check with
`./scripts/gen-env.sh --check`:

```bash
APP_IMAGE=ghcr.io/your-org/app@sha256:<digest>
MIGRATION_IMAGE=ghcr.io/your-org/migration@sha256:<digest>
```

### Mailpit appears in production

Only `docker/compose.dev.yml` defines it. Remove this file from the `-f` list.

### Multiple scheduler instances duplicate cron jobs

**Cause:** The replicas do not share the lease. They have different `REDIS_QUEUE_PREFIX` values or different
Redis instances. Check the key `<prefix>:scheduler:leader`.

### Health endpoint returns 503 even though the API is up

`GET /api/v1/health` checks PostgreSQL, both Redis instances and the heap. Read `checks` in the body to find
the fault. `GET /api/v1/health/live` shows that the process is alive.

## Observability

### Metrics endpoint returns 403 Forbidden or no data

The path is `/metrics`, without `/api` or `/v1`.

- **No data:** set `ENABLE_METRICS=true`.
- **403:** the address of the scraper is not in `METRICS_ALLOW_CIDRS`. An empty list allows loopback only. See
  [Metrics endpoint](./runbook.md#6-metrics-endpoint-unreachable-or-leaking).

### OpenTelemetry traces don't reach the collector

1. Set `OTEL_ENABLED=true`.
2. Point `OTEL_EXPORTER_OTLP_ENDPOINT` at the HTTP port of the collector (4318), not the gRPC port.
3. Set `OTEL_DEBUG=true` to print the DNS and authentication errors of the SDK.

### Audit logs missing for an action

Check that the aggregate publishes an event, and that a stream in
`libs/modules/src/audit-log/application/listeners/audited-event-streams.ts` matches its name. If both are
correct, go to [Audit log missing events](./runbook.md#3-audit-log-missing-events).

`terms.*` rows have no organization, so `GET /api/v1/audit-logs` never shows them. Read them in the database
with an operator role.

## Inspecting slow queries

These queries need `pg_stat_statements`. To load it, use the
[stats overlay](../examples/postgres-with-stats/README.md). A managed PostgreSQL usually has it. The account must
be a superuser or have this grant:

```sql
GRANT pg_read_all_stats TO <your_ops_user>;
```

### Top 10 slowest by total execution time

```sql
SELECT
  substring(query, 1, 120) AS query_snippet,
  calls,
  round(total_exec_time::numeric, 2)  AS total_ms,
  round(mean_exec_time::numeric, 2)   AS mean_ms,
  rows
FROM pg_stat_statements
ORDER BY total_exec_time DESC
LIMIT 10;
```

### Top 10 by mean execution time (rare-but-slow queries)

Use the same query with `WHERE calls > 100` and `ORDER BY mean_exec_time DESC`. The filter removes the noise of
queries that ran a few times.

### Reset stats after a deploy

```sql
SELECT pg_stat_statements_reset();
```

### Slow query log entries

The overlay logs each query over 500 ms (`log_min_duration_statement`):

```bash
docker compose logs postgres | grep "duration:"
```
