# Troubleshooting

Common failure modes and their resolutions. Issues are grouped by surface area;
search this page first when something breaks before opening an issue.

## Local development

### `pnpm install` fails with `EPERM` on Windows

The Prisma engine binaries are downloaded into `node_modules` and Windows
sometimes locks them while Node is still running. Stop any running `nx serve`
processes (api/worker/scheduler), then re-run install. If the error persists,
delete `node_modules\@prisma\engines` and reinstall.

### `nx sync` reports drift after every command

`nx sync` keeps `tsconfig` `references` in sync with the project graph. Drift
means a project file moved or a new dependency was added. Run
`pnpm nx sync` once and commit the resulting changes.

### Vitest cannot find tests in a new folder module

Folder modules have **no project and no `vitest.config.mts` of their own**. The
single `libs/modules/vitest.config.mts` (its `rootDir` is `libs/modules`) picks
a new `src/<context>/**/*.spec.ts` up automatically. `libs/infra` works the same
way at the group level: one `libs/infra/vitest.config.mts` (its `rootDir` is
`libs/infra`) picks up `src/<folder>/**/*.spec.ts`. Other standalone libs
(`libs/core`, composition projects) keep their own `vitest.config.mts` built
with `defineVitestConfig` from the workspace-root `vitest.shared.ts`, and the
`@nx/vitest` plugin infers their `test` target from it. If a new standalone lib
has no `test` target, confirm its `vitest.config.mts` exists, then run
`pnpm nx reset` so the daemon re-reads the project graph. The include/exclude
globals live in `vitest.shared.ts`, not in the per-project file.

### `cannot find module '@nestjs-fastify-nx/...'` after a fresh checkout

Run `pnpm install && pnpm prisma generate && pnpm nx sync`. Workspace imports
resolve through pnpm workspace links, not through `tsconfig` paths: every lib
ships a `package.json` with its `name`/`exports` and declares its siblings as
`workspace:*`. A new lib therefore needs `pnpm install` before it resolves.
`nx sync` only maintains TypeScript project references. The Prisma 7
`prisma-client` generator emits the client into
`libs/infra/src/database/generated/prisma` (gitignored — regenerated on
`postinstall`); consumers import Prisma types from the
`@nestjs-fastify-nx/infra/database` barrel, not from `@prisma/client` directly.

### Nx marks a build/typecheck "flaky", or `tsc` errors with TS6305 / EPERM

Symptom: `nx affected` succeeds but prints "Nx detected a flaky task", or an occasional
`TS6305: Output file ... has not been built` / `EPERM: permission denied, ...\.nx\...`.

Cause: on Windows, the Nx daemon and Windows Defender hold short-lived locks on `.nx/` and
`dist/out-tsc/` while parallel `tsc --build` / webpack tasks read and write there. A lock
contention makes one task fail transiently; Nx then remembers the task as flaky until reset.
It is an environment race, not a code error — the same task passes on the next run.

Resolution:

```bash
pnpm nx daemon --stop   # release daemon file locks
pnpm nx reset           # clear the cache + flaky task history
pnpm nx affected -t lint typecheck test build --base=origin/main
```

Prevention: exclude the workspace folder from Windows Defender real-time scanning
(Settings → Virus & threat protection → Exclusions), which removes the main source of the
lock contention. CI on Linux runners does not hit this.

A second, distinct flavour is a hard native crash — `Assertion failed: (insertion_info.second)
== (true)` with exit code 134/130 — from the TypeScript 7 native compiler (`@typescript/native`,
the `typecheck`/`build` engine) or esbuild under Vitest. It is a bug in those pre-release native
binaries that only surfaces on **Windows** under Nx's concurrent task execution; there is no newer
`typescript@7` patch to bump to yet, and it does **not** reproduce on Linux — the `full-check` and
`CI` workflows run the same `nx run-many -t typecheck --all` green on every push to `main`, which
is the authoritative signal. It is not a code or type error. Treat a run that ends in this crash as
a flake:

```bash
# Re-run; it passes. To see every project's real result instead of aborting on the first flake:
pnpm nx run-many -t typecheck --nx-bail=false
# Or lower concurrency so fewer native processes race:
pnpm nx run-many -t typecheck --parallel=1
```

Never conclude "typecheck is failing" from this crash alone — confirm with `grep "error TS"`
(zero matches means no type error) or a single-project `pnpm nx run <project>:typecheck`.

### `pnpm codegen` crashes with `js-yaml does not provide an export named 'default'`

Symptom: `pnpm codegen` (orval) aborts before generating the client:

```
SyntaxError: The requested module 'js-yaml' does not provide an export named 'default'
```

Cause: the ESM config bundle of orval uses a default import of `js-yaml`. `js-yaml@5` is pure ESM and has
no default export, so the import fails. The `overrides` entry in `pnpm-workspace.yaml` (not
`package.json`) controls the `js-yaml` version. An open `>=` range lets a lockfile update move it to v5.

Resolution: keep the override capped at v4: `"js-yaml": ">=4.3.2 <5"` in `pnpm-workspace.yaml`. Keep
the cap until orval uses a named `js-yaml` import.

## Database & migrations

### `prisma migrate deploy` aborts mid-migration

Symptom: `current transaction is aborted, commands ignored until end of
transaction block`.

Cause: a migration's SQL contains an explicit `BEGIN`/`COMMIT`. Prisma already
wraps each migration in its own transaction, so the inner transaction
conflicts. Remove the explicit transaction markers — the migration's
statements run atomically already.

### `foreign key constraint cannot be implemented`

Symptom appears mostly on dev DBs after switching between feature branches.

Cause: tables created by another branch (e.g., `sessions`, `accounts`,
`verifications`) already exist and reference `users.id` with a mismatched type,
so the incoming migration cannot add its constraint.

Resolution: drop the orphan tables on the dev DB and re-run migrate:

```sql
DROP TABLE IF EXISTS sessions, accounts, verifications CASCADE;
```

Production deployments will not hit this — the orphan tables exist only on
local DBs that have run feature-branch migrations.

## Eventing & Outbox

### Domain events hang or time out

Symptom: `outbox_events` rows stay pending, or the scheduler logs `Outbox dispatch` timeouts.

Cause: two separate budgets apply. `OUTBOX_TX_TIMEOUT_MS` (default 30 s) bounds only the claim
transaction. `OUTBOX_DISPATCH_TIMEOUT_MS` (default 30 s) bounds each listener dispatch. A listener
that runs past its budget keeps running, and the relay skips its row until the listener settles. If
the listener does not settle in 10 times the budget, the relay logs `Outbox listener never settled`
and tries the row again.

Resolution:

1. Find the slow listener in the scheduler logs. Move slow work (external calls, large queries) to a
   BullMQ job.
2. Increase `OUTBOX_DISPATCH_TIMEOUT_MS` only if a listener must legitimately take longer.
3. If the claim transaction times out, reduce `OUTBOX_BATCH_SIZE`.
4. If rows are parked after `OUTBOX_MAX_ATTEMPTS`, follow [Runbook → Outbox stuck](./runbook.md#1-outbox-stuck).

## BullMQ & queues

### Jobs stay in `failed` state forever

Symptom: jobs appear in the queue UI as failed and never retry.

Diagnostic: a job in the `failed` set is terminal; BullMQ keeps a job it will
still retry in `delayed` or `waiting`. It got there by exhausting its retry
budget (`attemptsMade === attempts`), by throwing `UnrecoverableError` (a
payload that breaks the wire contract, so `attemptsMade` can be lower than
`attempts`) or by stalling more often than the worker allows. Each of them is
the responsibility of the dead-letter queue. Inspect the matching DLQ
(`<queue>.dlq`, per `dlqNameFor()`) for the envelope. The separator is a dot,
not a colon: BullMQ reserves `:` for its own Redis key scheme.

### A reset, verification or invitation email never arrives

Symptom: the auth route answered 200 (`request-password-reset`, `change-email`,
the `verify-email` step that confirms an email change, `delete-user`,
`organization/invite-member`) but no message reached the mailbox
and the email queue holds no job for it.

Cause: the enqueue failed. Better Auth swallows what these mail callbacks
throw, so the response cannot show it. It takes a queue Redis that answers the
write with an error, for example `READONLY` on a replica after a failover or
`OOM` at `maxmemory`. An unreachable queue Redis behaves differently: the
enqueue waits for the connection instead of failing, and the route answers 503
once `HTTP_REQUEST_TIMEOUT_MS` elapses.

Diagnostic: search the api logs for `Auth email was not queued`. The line
carries the template and the error class and code, never the recipient or the
link, and the same failure is reported to Sentry tagged with `queue` and
`template`. `send-verification-email` awaits its callback, so that route
answers 500 instead. If the line is absent the job was queued: look at the
worker logs and the DLQ.

Resolution: repair the queue Redis. The message is not retried; the user has to
request it again.

### Welcome email sent twice for the same user

Symptom: a user receives the welcome email twice within seconds.

Cause: the listener was invoked twice (likely a duplicate domain event or a
worker restart between enqueue and acknowledge). The producer enqueues with
`jobId: welcome-email__<eventId>` so BullMQ deduplicates by job id — the
second enqueue is a no-op. Note the `__` separator: a custom job id containing
`:` makes BullMQ throw `Custom Id cannot contain :`, because `:` delimits its
internal Redis keys.

If duplicates still slip through, check that `event.eventId` is stable across
emits (it MUST be a deterministic value — typically the same UUID for the
same business event).

### Worker container stuck in `unhealthy`

Symptom: `docker compose ps` shows the worker as unhealthy even though logs
look fine.

Cause: the file-based liveness probe (`/tmp/worker-alive`) hasn't been
refreshed in 60 seconds. The worker writes that file once per heartbeat — a
stuck event loop or a frozen Redis connection prevents the refresh.

Diagnostic: `docker exec <worker> stat /tmp/worker-alive` to see the last
modify time. If it's old, exec into the container and check Redis
connectivity (`redis-cli -h redis-queue -p 6380 ping`).

## PgBouncer (connection pooler)

### `prepared statement "..." does not exist`

Symptom: Prisma queries fail with `ERROR: prepared statement "s0" does not exist`
when routed through pgbouncer.

Cause: pgbouncer is running in transaction mode without prepared-statement
tracking. In transaction mode each statement may execute on a different server
connection, so a statement prepared on connection A is not visible on connection B.

Resolution:

1. Verify you are running `edoburu/pgbouncer:1.23.1` or newer (≥ 1.21 required).
2. Confirm `max_prepared_statements = 200` is set in `pgbouncer.ini`
   (or `MAX_PREPARED_STATEMENTS=200` in the compose service env).
3. Restart the pgbouncer container — the setting is only read at startup.

### SCRAM hash mismatch — pgbouncer cannot authenticate to Postgres

Symptom: pgbouncer logs `wrong password` or `SASL authentication failed` at
startup, and all client connections immediately fail.

Cause: `userlist.txt` was generated with the wrong password, or the password
changed in Postgres without a restart of the pooler.

Resolution:

1. Check `docker logs <pgbouncer-container>` for `Wrote authentication credentials`. The log must
   show one line for the api role and one line for the scheduler role.
2. If the password changed in Postgres, destroy and recreate the pgbouncer
   container so the startup script regenerates `userlist.txt`.
3. Verify that `API_DB_PASSWORD` and `SCHEDULER_DB_PASSWORD` in `.env` are the values that
   `db-grants` applied.

### Migration container hangs or `prisma migrate deploy` fails through pooler

Symptom: the migration container exits with `prepared statement` errors or
hangs indefinitely at startup.

Cause: the migration container is connecting through pgbouncer. Prisma migrate
uses session-scoped DDL operations (advisory locks, `SET LOCAL`) that are
incompatible with transaction mode.

Resolution: set `DATABASE_DIRECT_URL`. `prisma.config.ts` resolves the datasource
as `DATABASE_DIRECT_URL || DATABASE_URL`, so setting it points every Prisma CLI
invocation — including `migrate deploy` — straight at Postgres while the app keeps
using the pooled `DATABASE_URL`. (`apps/migration/src/main.ts` does not rewrite
`DATABASE_URL`; it only splices in a `DB_PASSWORD_FILE` secret when one is set.)
When using the compose overlay this is already set — verify with:

```bash
docker compose config | grep -A5 'migration:'
# Should show DATABASE_DIRECT_URL pointing at postgres:5432, not pgbouncer:6432
```

### `/health/dependencies` returns 503 — pgbouncer probe failing

Symptom: `GET /api/v1/health/dependencies` returns 503 with `pgbouncer: { status: 'down' }`.
(The pgbouncer check lives on `/health/dependencies`, not the readiness probe — see
`docs/observability.md` for why deep dependencies are kept off `/health/ready`.)

Cause: pgbouncer is unreachable on `DATABASE_URL`. The `PgBouncerHealthIndicator`
opens an ephemeral pg Client to the pooler endpoint and reports unhealthy on any
connection error or 2-second timeout.

Resolution:

1. `docker compose ps pgbouncer` — confirm the container is healthy.
2. Check pgbouncer logs: `docker logs <pgbouncer-container> --tail 50`.
3. Confirm `DATABASE_URL` in the api service env points at `pgbouncer:6432`,
   not `postgres:5432`.
4. Confirm `DATABASE_DIRECT_URL` is also set — the indicator is a no-op when
   it is absent (returns `skipped`), so if you see `down` the env var is set.

### `remaining connection slots reserved for replication`

Symptom: pgbouncer logs `ERROR: remaining connection slots are reserved for
non-replication superuser connections` when acquiring a server connection.

Cause: `default_pool_size` (or `reserve_pool_size`) combined with pgbouncer's
admin connections are pushing total connections above Postgres `max_connections`.

Resolution:

1. Raise Postgres `max_connections` (restart required), or
2. Lower `PGBOUNCER_POOL_SIZE` so total server connections fit within
   `max_connections - 5` (leave headroom for superuser admin access), or
3. Lower `DATABASE_POOL_MAX` on the app side to reduce the required pool size.

## HA pgbouncer (2× + HAProxy)

These failure modes apply only when using the `examples/pgbouncer-ha/` overlay.

### HAProxy reports "no available backends"

Symptom: all app queries fail with connection refused or timeout; HAProxy logs
`backend pgbouncers has no server available`.

Cause: both pgbouncer instances failed their healthchecks simultaneously.

Diagnostic:

```bash
docker compose logs pgbouncer-1 pgbouncer-2 --tail 50
docker compose ps pgbouncer-1 pgbouncer-2
```

Common sub-causes:

- Both pgbouncer containers are unhealthy (SCRAM hash mismatch, Postgres down).
  Resolve the underlying pgbouncer issue; HAProxy will re-admit backends once
  `rise=2` consecutive healthchecks pass.
- The `healthcheck_user` role is missing from Postgres. HAProxy's `pgsql-check`
  fails authentication for both backends. Create the role (see
  `examples/pgbouncer-ha/README.md`) or temporarily remove `option pgsql-check`
  to fall back to plain TCP checks.
- HAProxy config file is invalid. Run `docker compose exec haproxy haproxy -c -f
/usr/local/etc/haproxy/haproxy.cfg` to validate.

### Split-brain after Postgres failover

Symptom: after a Postgres primary failover (Patroni promotion, RDS failover),
queries succeed on some app replicas and fail on others.

Cause: HAProxy routes traffic to whichever pgbouncer instances are healthy by
TCP. Neither HAProxy nor pgbouncer tracks the Postgres primary endpoint
automatically — both still point at the old `DB_HOST`.

Resolution:

1. Update `DB_HOST` (or `DATABASE_URL`) to the new Postgres primary address.
2. Restart pgbouncer-1 and pgbouncer-2 so they reconnect to the new primary:
   ```bash
   docker compose restart pgbouncer-1 pgbouncer-2
   ```
3. Verify with `docker compose logs pgbouncer-1 pgbouncer-2` — look for
   successful backend connections.

For automated failover, use a managed pooler (Option D — RDS Proxy, Supavisor)
that integrates with the underlying Postgres HA mechanism, or add a Patroni-aware
sidecar that rotates `DB_HOST` and issues a `RELOAD` to pgbouncer via its admin
console (`PGPASSWORD=... psql -h localhost -p 6432 -U pgbouncer pgbouncer -c RELOAD`).

### Healthcheck flapping (backends oscillate between UP and DOWN)

Symptom: HAProxy logs alternate between `Server pgbouncers/pgb1 is UP` and
`Server pgbouncers/pgb1 is DOWN` within seconds; app sees intermittent errors.

Cause: the `inter=2s` probe interval or `rise`/`fall` thresholds are too
aggressive for the cluster's startup or network latency.

Resolution: increase `inter`, raise `rise`, or lower `fall` in `haproxy.cfg`:

```haproxy
# Less sensitive — marks DOWN after 5 failures, UP after 3 successes
server pgb1 pgbouncer-1:6432 check inter 3s rise 3 fall 5
server pgb2 pgbouncer-2:6432 check inter 3s rise 3 fall 5
```

Rebuild haproxy after editing the config:

```bash
docker compose up -d --force-recreate haproxy
```

Also add `start_period` to the pgbouncer healthcheck in the compose overlay if
containers are slow to initialize (the SCRAM hash-generation step takes ~1 s on
first boot).

### Stale connection surge after failover

Symptom: immediately after pgbouncer-1 recovers and HAProxy re-admits it, the
app sees a brief spike in connection-setup latency and a `connection reset`
error rate.

Cause: expected behaviour. HAProxy closes existing server-side connections to a
backend when it is marked DOWN. Prisma's connection pool re-establishes on the
next query. The surge lasts for one pool-fill cycle (~`DATABASE_POOL_MAX ×
connect_timeout` ms) and self-resolves.

No action required. If the surge causes unacceptable latency spikes, pre-warm
the pool after restart by sending a low-cost query (e.g. `SELECT 1`) from a
readiness probe before routing real traffic.

## Production deployment

### `compose.prod.yml` refuses to start because an image digest is missing

Symptom: Compose reports that `APP_IMAGE` or `MIGRATION_IMAGE` is unset or is
not immutable.

Cause: production runs only explicitly selected, digest-pinned images. Set both
values in `.env`:

```bash
APP_IMAGE=ghcr.io/your-org/app@sha256:<digest>
MIGRATION_IMAGE=ghcr.io/your-org/migration@sha256:<digest>
```

### Mailpit appears in production

Symptom: `compose up` brings up a `mailpit` container in production.

Cause: the prod overlay puts mailpit behind a `dev-only` profile. If it's
running, you've forced it on with `--profile dev-only`. Remove the flag.

### Multiple scheduler instances duplicate cron jobs

Symptom: scheduled jobs fire 2+ times per cron tick.

Cause: scheduler leadership is not being shared, usually because replicas use different
`REDIS_QUEUE_PREFIX` values or cannot reach the same Redis instance. Inspect the
`<prefix>:scheduler:leader` key and Redis connectivity. Only the owner-token lease holder runs cron
and outbox work; followers should remain idle.

### Health endpoint returns 503 even though the API is up

Endpoint: `GET /api/v1/health`.

The terminus check fails any of: DB connectivity, Redis cache ping, Redis
queue ping, memory limit. Hit `GET /api/v1/health/live` to confirm the
process itself is alive — that endpoint always returns 200 — then check
the failing dependency from the JSON body of `/health`.

## Observability

### Metrics endpoint returns 403 Forbidden or no data

Endpoint: `GET /metrics` — the controller is `VERSION_NEUTRAL` and `configure-http-app.ts`
excludes it from the global `api` prefix, so it carries neither `/api` nor `/v1`.

Cause 1: `ENABLE_METRICS=false` in the env. Set it to `true` to enable Prometheus
collection.

Cause 2 (403): the TCP peer address is not in `METRICS_ALLOW_CIDRS`. The guard
reads `socket.remoteAddress`, not `req.ip`, because a client can spoof
`X-Forwarded-For`. Loopback (`127.0.0.1`, `::1`) is always allowed. An empty
list therefore allows loopback only.

Resolution: add the range that the scraper connects from to `METRICS_ALLOW_CIDRS`
(for example `172.16.0.0/12` for the Docker bridge, or `10.0.0.0/8` for a private network).

### Metrics endpoint unreachable or leaking data (see runbook)

See `docs/runbook.md` → Section 6 (Metrics endpoint issues) for ops procedures
and security hardening steps.

### OpenTelemetry traces don't reach the collector

1. Confirm `OTEL_ENABLED=true`. The SDK is bootstrapped only when this is set.
2. Verify `OTEL_EXPORTER_OTLP_ENDPOINT` points at the collector's HTTP port
   (usually `4318`), not the gRPC port.
3. Set `OTEL_DEBUG=true` to print SDK diagnostics to stderr — most failures
   surface as DNS or auth errors there.

### Audit logs missing for an action

`AuditLog` rows are written by `AuditLogListener`, which subscribes to a full stream for
each context, such as `users.*`. If an action you expected to be audited is missing, check
that the producing aggregate publishes an event, and that a stream in
`libs/modules/src/audit-log/application/listeners/audited-event-streams.ts` matches its name.

`terms.*` rows have no organization, because a legal document belongs to the platform. Row security
hides them from `GET /api/v1/audit-logs`, which shows one organization. Read them in the database
with an operator role.

## Inspecting slow queries

Requires `pg_stat_statements` to be loaded. For self-hosted Postgres, apply the
opt-in compose overlay at `examples/postgres-with-stats/` (one restart needed).
For managed Postgres (RDS, Cloud SQL, Supabase, Neon), the extension is usually
pre-enabled; run `SELECT * FROM pg_extension WHERE extname = 'pg_stat_statements'`
to confirm, then the queries below work immediately.

**Note:** inspecting `pg_stat_statements` requires `pg_read_all_stats` role
membership (or superuser) on the connecting account. Grant it to your ops user:

```sql
GRANT pg_read_all_stats TO <your_ops_user>;
```

### Top 10 slowest by total execution time

Identifies the queries consuming the most cumulative DB time — the best
candidates for indexing or read-replica offload.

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

Catches outlier queries that run infrequently but take a long time each call.
Filter `calls > 100` to exclude queries that have only run once or twice and
whose high mean is statistical noise.

```sql
SELECT
  substring(query, 1, 120) AS query_snippet,
  calls,
  round(total_exec_time::numeric, 2)  AS total_ms,
  round(mean_exec_time::numeric, 2)   AS mean_ms,
  rows
FROM pg_stat_statements
WHERE calls > 100
ORDER BY mean_exec_time DESC
LIMIT 10;
```

### Reset stats after a deploy

Clear accumulated stats to get a clean baseline for a new code version:

```sql
SELECT pg_stat_statements_reset();
```

### Slow query log entries

The compose overlay sets `log_min_duration_statement = 500` — any query over
500 ms appears in the Postgres container log as a `duration: N ms` line. Filter
with:

```bash
docker compose logs postgres | grep "duration:"
```

Adjust the threshold in the overlay YAML (`log_min_duration_statement=<ms>`) if
you need to catch faster queries during a load test, then restore to 500 after.
