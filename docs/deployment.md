# Deployment

## Prerequisites

- Docker 24+ and Docker Compose v2
- A container registry
- PostgreSQL 19 and Redis 8
- S3-compatible storage (Garage is bundled)

## Environment Variables

`./scripts/gen-env.sh --prod` writes the env files. Read [Docker Compose (Production)](#docker-compose-production) for the procedure and [Environment Variables](environment.md) for each variable.

## Building Images

The [release workflow](../.github/workflows/release.yml) builds the images when a release pull request merges. A tag that you push by hand publishes nothing.

To build by hand:

```bash
IMAGE_REGISTRY=your-registry IMAGE_NAMESPACE=your-project IMAGE_TAG=latest \
  docker buildx bake -f docker-bake.hcl production --load
```

`build-prod.sh` uses the same Bake file and can boot a smoke test:

```bash
./scripts/build-prod.sh  # build only
./scripts/build-prod.sh --boot --context default --project nestjs-fastify-nx-smoke-check
```

`--boot` needs a local Docker context and an unused project name. It uses its own database, credentials, S3 and SMTP. On success it prints the command that stops the project. Do not use `compose.prod-smoke-db.yml` for a deployment.

## Database Migrations

The boilerplate keeps one migration, `20260501T0000_init`, which creates the full schema. `pnpm check:workspace` refuses a second one until a project freezes this one.

| File                                         | Who writes it       | Content                                                               |
| -------------------------------------------- | ------------------- | --------------------------------------------------------------------- |
| `prisma/contract.prisma`                     | You                 | Models, checks, partial indexes, row-level security policies          |
| `app/20260501T0000_init/init.sql`            | You                 | SQL that the contract cannot express: triggers, functions, partitions |
| `app/20260501T0000_init/roles.sql`           | You                 | The database roles that the policies of the contract name             |
| `migration.ts`, `migration.json`, `ops.json` | `pnpm db:fold-init` | The operations that Prisma runs                                       |
| `prisma/migrations/snapshots/`               | `pnpm db:fold-init` | The contract that `migration.ts` imports                              |

To change the schema:

1. Change `prisma/contract.prisma`, and `init.sql` if necessary.
2. Run `pnpm db:fold-init`.
3. Create your local database again. This deletes all its data:

   ```bash
   docker compose --env-file .env -f docker/compose.yml -f docker/compose.dev.yml exec postgres dropdb -U postgres --force nestjs_db
   docker compose --env-file .env -f docker/compose.yml -f docker/compose.dev.yml exec postgres createdb -U postgres nestjs_db
   pnpm db:deploy && pnpm db:seed
   ```

**A database that ran an earlier `init` does not get the change.** If the contract changed, `prisma db migrate` stops with `MIGRATION.SIGNATURE_NOT_IN_GRAPH`. If only `init.sql` changed, it prints "Already up to date" and exits with code 0. Read [The database has a different contract](./runbook.md#5a-the-database-has-a-different-contract).

**Do not run `prisma db update`**, although the error message suggests it. It deletes each table that the contract does not declare, and the partitions of `audit_logs` are such tables.

### Before your project goes to production

Stop the fold before the first deploy to a database with data to keep:

1. [Freeze the migrations that a database ran](./forking.md#freeze-the-migrations-that-a-database-ran).
2. For each later schema change, edit `contract.prisma`, then run `pnpm db:generate` and `pnpm db:plan --name <slug> --from <last migration>`, for example `--from 20260501T0000_init`. This writes a migration and does not apply it.
3. Add custom SQL to the new `migration.ts` with `rawSql()`, and run the file with `node` to write `ops.json` again.
4. Run `pnpm db:deploy` to apply it.

Never edit a migration that a database applied; write a new one that corrects it. Keep each migration additive: expand, backfill, and contract in a later release. Do not reset a database that holds data, and do not edit the tables in its `prisma` schema.

Run the migration image **before** you start the api:

```bash
docker run --rm \
  -e DATABASE_URL=postgresql://... \
  ghcr.io/your-org/your-repo/migration:<version>
```

To create the admin user in the same run, add `-e RUN_SEED=true -e SEED_ADMIN_EMAIL=... -e SEED_ADMIN_PASSWORD=...`.

## Docker Compose (Production)

Compose reads `.env` for interpolation. Each process also gets its own mode-0600 file with only the credentials it uses. `gen-env.sh` writes all five files:

```bash
./scripts/gen-env.sh --prod          # .env + .env.{api,worker,scheduler,migration}
./scripts/gen-env.sh --check         # lists what is missing, and credentials in the wrong file
./scripts/gen-env.sh --prod --force  # rebuilds the per-app files, for example after a new key
```

Then:

1. Replace the placeholders `BETTER_AUTH_URL`, `FRONTEND_BASE_URL`, `CORS_ORIGINS`, `STORAGE_PUBLIC_ENDPOINT` and `MAIL_*` (worker only). Behind a proxy, also replace `TRUST_PROXY_CIDRS=none`.
2. Set `APP_IMAGE` and `MIGRATION_IMAGE` to image digests.
3. Deploy. Use the same three commands to upgrade, and stop when one fails:

```bash
docker compose --env-file .env -f docker/compose.yml -f docker/compose.prod.yml run --rm migration
docker compose --env-file .env -f docker/compose.yml -f docker/compose.prod.yml run --rm --no-deps db-grants
docker compose --env-file .env -f docker/compose.yml -f docker/compose.prod.yml up -d
```

Do not upgrade with `up -d` alone. It removes the running containers before the migration starts, so a failed migration leaves the api, worker and scheduler stopped.

`--force` takes the credentials from `.env`, keeps your other values in each per-app file, and removes the credentials that the process must not hold. It first copies each file to `<file>.bak-<timestamp>`.

### Rotate the generated secrets

`--rotate-secrets` replaces every generated secret in `.env` and in the per-app files. It asks for confirmation; `--yes` skips the question. Know the effects first:

- All sessions end. Stored OAuth tokens and [two-factor secrets](./authentication-flow.md#two-factor-sign-in) become unreadable.
- It writes new Garage keys. With an external S3 provider, put its keys back.
- PostgreSQL reads `POSTGRES_ADMIN_PASSWORD` only when it creates the volume. Set the new password in the database before you restart, or `migration` and `db-grants` cannot connect.

```bash
./scripts/gen-env.sh --prod --rotate-secrets

# Enter the new POSTGRES_ADMIN_PASSWORD from .env. Use your POSTGRES_ADMIN_USER and POSTGRES_DB.
docker compose --env-file .env -f docker/compose.yml -f docker/compose.prod.yml \
  exec postgres psql -U postgres -d nestjs_db -c '\password'

docker compose --env-file .env -f docker/compose.yml -f docker/compose.prod.yml up -d

# The old storage key works until you delete it. Its ID is in the .env backup.
docker compose --env-file .env -f docker/compose.yml -f docker/compose.prod.yml \
  exec garage /garage key delete --yes <old STORAGE_ACCESS_KEY>
```

`db-grants` sets the new passwords of the three runtime roles. When the stack is healthy, delete the `.bak-*` files: they contain the old credentials.

### One image, three processes

The `app` image contains the api, worker and scheduler. Each service selects its process with `command: node dist/apps/<service>/main.js` and scales on its own:

```bash
docker compose --env-file .env -f docker/compose.yml -f docker/compose.prod.yml \
  up -d --scale worker=4
```

To roll back all three, set `APP_IMAGE` to an earlier digest. To roll back one, override only its image and keep its `command:`

```yaml
# docker/compose.rollback.yml
services:
  worker:
    image: ghcr.io/your-org/your-repo/app@sha256:<older-digest>
```

```bash
docker compose --env-file .env \
  -f docker/compose.yml -f docker/compose.prod.yml -f docker/compose.rollback.yml \
  up -d --no-deps worker
```

The containers have a read-only root filesystem and a 64 MiB `/tmp`. The api spools uploads to the `upload_spool` volume, which has no size limit: keep 400 MiB free per api replica (**Upload spool** in [Environment Variables](environment.md#rate-limiting--request-body-limits)). It needs no backup.

### Small VPS: the lite profile

Idle memory, measured on 2026-10-23 without traffic:

| Stack                                 | Total   |
| ------------------------------------- | ------- |
| `compose.prod.yml`                    | 609 MiB |
| `compose.prod.yml + compose.lite.yml` | 568 MiB |
| `+ compose.malware-scan.yml`          | 1.6 GiB |

`compose.lite.yml` is for one host with 1–2 GiB of RAM:

- **No Garage.** `STORAGE_DRIVER=local` stores files on the `local_storage` volume, and the api serves the presigned URLs. Back up this volume together with PostgreSQL.
- **Tighter limits.** PostgreSQL has `shared_buffers=128MB` and `max_connections=40`. The apps have smaller pools, less concurrency and a memory cap.
- **Single host only.** Use `s3` for Swarm or more than one api host.

```bash
./scripts/gen-env.sh --prod   # also writes STORAGE_LOCAL_SIGNING_SECRET into .env.api
export STORAGE_PUBLIC_ENDPOINT=https://api.example.com   # public api origin

docker compose --env-file .env \
  -f docker/compose.yml -f docker/compose.prod.yml -f docker/compose.lite.yml up -d
```

To upgrade, first run `migration` and `db-grants` as above, with the same three `-f` options. Keep the `GARAGE_*` values in `.env`: Compose reads them even though Garage does not start.

### Malware scanning (opt-in)

The overlay starts ClamAV and enables the scan on api and worker:

```bash
docker compose --env-file .env \
  -f docker/compose.yml -f docker/compose.prod.yml -f docker/compose.malware-scan.yml up -d
```

To upgrade, first run `migration` and `db-grants` with the same three `-f` options.

- ClamAV uses about 1 GiB idle and about 2 GiB for a short time after each signature update. The overlay limits it to 3 GiB.
- The overlay also works with `compose.lite.yml`, which then needs about 1.6 GiB. On a 1 GiB host, run clamd on another machine in place of the overlay: set `MALWARE_SCANNER_ENABLED=true` in `.env.api` and `.env.worker`, and `MALWARE_SCANNER_HOST`/`MALWARE_SCANNER_PORT` in `.env.worker`.
- If you raise `MALWARE_SCANNER_TIMEOUT_MS` (30 s), raise `CLAMD_CONF_MaxScanTime` (25 s) too, and keep it a few seconds lower. Read **Scanner limits** in [Environment Variables](environment.md#storage-s3-compatible).
- On Swarm, attach `malware-scanner` to `app-net`.

## Network Exposure & Port Binding

`compose.yml` publishes PostgreSQL, Redis and Garage on `127.0.0.1` for development. `compose.prod.yml` removes these ports and publishes only the api, on `${API_BIND_HOST:-127.0.0.1}:${API_PORT:-3000}`.

> Docker port publishing **bypasses `ufw` and `firewalld`**. A mapping without an address (`5432:5432`) or with `0.0.0.0` is open to the internet even behind a "deny" rule. Keep the `127.0.0.1` prefix, or use a cloud security group or a `DOCKER-USER` rule.

### Exposing the api

- **TLS proxy on the host**: `proxy_pass http://127.0.0.1:${API_PORT}`.
- **Proxy or tunnel container on the compose network**: use `api:${PORT}`, and remove `ports:` from the api service.
- **Direct exposure** (managed load balancer): set `API_BIND_HOST=0.0.0.0`.

Then set `TRUST_PROXY_CIDRS`. The api does not start in production without it: list the proxy, or use `none` if clients connect directly. Read [Client IP behind a proxy](#client-ip-behind-a-proxy).

### Swarm

The header of `compose.swarm.yml` describes the cluster setup and the node labels. The manager needs the repository and Node, but no `pnpm install`:

```bash
set -o pipefail
docker compose -p app --env-file .env \
  -f docker/compose.yml -f docker/compose.prod.yml -f docker/compose.swarm.yml \
  config --format json \
  | node scripts/security/swarmify-compose.mjs \
  | docker stack deploy --with-registry-auth -c - app
```

- Do not pass the compose files to `docker stack deploy -c` directly: it rejects some keys and ignores `tmpfs`, which the liveness files need.
- Use the stack name as the value of `-p`. It becomes the prefix of the network and the volumes.
- The output of `config` contains every secret. Do not save it.
- Swarm ignores `security_opt`. On each node, set `"no-new-privileges": true` in `/etc/docker/daemon.json` and restart Docker.
- Swarm ignores `depends_on`. For a release that changes the schema, run `migration` and `db-grants` to completion before the deploy, with the commands in the header of `compose.swarm.yml`. The old release then serves on the new schema, so the migration must be additive. Do not remove `db-grants` from the stack.
- `API_BIND_HOST` has no effect: the routing mesh publishes the api.
- The routing mesh hides the client address: the api sees an address of the `ingress` network (`10.0.0.0/8` by default) for the proxy and for a direct client. Put that range in `TRUST_PROXY_CIDRS` only if nothing but the proxy can reach the published port. If not, put the proxy and the api on their own overlay network with a pinned subnet, drop the published port and trust that subnet.

## Observability

To start Prometheus, Grafana, Jaeger and Loki, read [Enable the local stack](./observability.md#enable-the-local-stack). The overlay binds its ports to `127.0.0.1`.

### Viewing logs & errors on a headless server

Containers log JSON to stdout. Docker rotates the logs at 5 × 50 MB.

```bash
# Follow one app
docker compose -f docker/compose.yml -f docker/compose.prod.yml logs -f api

# All lines of one request
docker compose -f docker/compose.yml -f docker/compose.prod.yml logs api | grep 'req-019732db'

# Readable format
docker compose -f docker/compose.yml -f docker/compose.prod.yml logs api | npx pino-pretty
```

To find the cause of an error:

1. Take the `requestId` from the error response.
2. `grep` it in the logs.
3. Filter by the `requestId` tag in Sentry for the stack trace.
4. For a slow request, open the `trace_id` of the log line in Jaeger (needs `OTEL_ENABLED=true`).

Do not publish the dashboards. Use an SSH tunnel, a VPN or a managed backend:

```bash
# On your workstation. Then open http://localhost:16686
ssh -L 16686:localhost:16686 -L 3001:localhost:3001 -L 9090:localhost:9090 user@your-server
```

## Release Process

[Nx Release](https://nx.dev/features/manage-releases) derives the version and `CHANGELOG.md` from the [Conventional Commits](https://www.conventionalcommits.org/). Do not edit either by hand. `feat` gives a minor version, `fix`/`perf`/`refactor` a patch, and `feat!` or `BREAKING CHANGE` a major.

1. Merge your work to `main`.
2. Run the **Version and Tag** workflow (`version.yml`). `dry-run: true` shows the version and changes nothing; `pnpm release:dry` does the same locally. The workflow pushes the branch `release/v{version}`. Do not use `pnpm release`: branch protection rejects its push.
3. In the job summary, select **Open the release pull request** and keep the title of the form. Merge it from your own account: GitHub does not start the next workflow for a merge that a workflow made.
4. [tag-release.yml](../.github/workflows/tag-release.yml) tags the merged commit and calls the [release workflow](../.github/workflows/release.yml), which does this for each image (`linux/amd64`):
   - builds it locally and scans it with **Trivy**. A fixable HIGH or CRITICAL finding stops the release before the push;
   - pushes it to `ghcr.io/<owner>/<repo>` by digest, with SBOM and SLSA provenance;
   - signs the digest with **Cosign** and verifies the signature.

   When both images pass, the version tags, `sha-<commit>` and, for a stable release, `latest` move to the signed digests. If one fails, no tag moves.

5. The tag workflow creates the GitHub Release.
6. Deploy the new images yourself: CI does not.

To verify a signature, read [Security](./security.md).

**First release in a fork:** Nx reads the current version from the last `v*` tag. If there is none, create your baseline once: `git tag v0.1.0 && git push origin v0.1.0`.

**No release token is needed.** The default `GITHUB_TOKEN` is sufficient. Do not add a personal token with push access to `main`: it bypasses the branch protection.

## Health Checks

| Endpoint                          | Checks                                                                      |
| --------------------------------- | --------------------------------------------------------------------------- |
| `GET /api/v1/health`              | Database, memory, both Redis                                                |
| `GET /api/v1/health/ready`        | **Readiness probe**: primary database and both Redis                        |
| `GET /api/v1/health/live`         | **Liveness probe**: `200` while the process runs                            |
| `GET /api/v1/health/dependencies` | BullMQ, PgBouncer, replica lag. For dashboards; needs the metrics allowlist |

> Never point a probe at `/health/dependencies`. One shared dependency would take every replica out of service at once.

The worker and the scheduler refresh `/tmp/worker-alive` and `/tmp/scheduler-alive` every 30 seconds.

## Scaling

- **api**: set `API_REPLICAS`. Plain Compose publishes one fixed host port, so a second replica fails with `port is already allocated`. Use Swarm, or remove the port and put a proxy container on the compose network. The proxy must support WebSocket upgrades.
- **worker**: set `WORKER_REPLICAS`. Throughput is concurrency (`WORKER_EMAIL_CONCURRENCY`, `WORKER_UPLOAD_CONCURRENCY`) × replicas.
- **scheduler**: more replicas give failover only. One leader holds a Redis lease (`bull:scheduler:leader`); a takeover needs at most 40 seconds.
- **Rate limits** are counters in Redis for the whole cluster. Do not multiply them by the replicas.
- **Database connections**: check the formula in [Connection Pooling](#connection-pooling) before you add replicas.

### Client IP behind a proxy

The proxy must append the peer address to `X-Forwarded-For`, or overwrite the header. Set `TRUST_PROXY_CIDRS` to the addresses that the proxy connects from, for example `10.0.1.5`. If no proxy is in front of the api, set it to `none`. Production does not start with an empty value.

- A proxy that is not in the list becomes the client IP of every request, so all its clients share one budget for each IP limit, sign-in included.
- **A server that renders pages (SSR) and calls the api is a proxy too.** It must send the address of its visitor in `X-Forwarded-For`, and its own address must be in the list. If it forwards only the cookie, all visitors share the [limits of one network](./environment.md#rate-limiting--request-body-limits).
- If a client can also connect from a listed range, it chooses its own IP and avoids every IP limit.

The metrics allowlist ignores `X-Forwarded-For` and uses the TCP peer address.

## Capacity limits

These values come from the configuration, not from a load test. Run one before you commit to a throughput.

| Component                           | Default limit                                                      | At the limit                                               |
| ----------------------------------- | ------------------------------------------------------------------ | ---------------------------------------------------------- |
| Outbox relay                        | 1000 events per poll (50 × 20), 8 deliveries at a time, one leader | `outbox_lag_seconds` increases                             |
| Email queue                         | 5 jobs at a time per worker; 100 per minute for all workers        | Jobs wait. More workers do not raise the rate limit        |
| Upload verification queue           | 5 jobs at a time per worker                                        | Files stay in `VERIFYING`                                  |
| Multipart uploads                   | 4 at a time per api process, 2 per user                            | `429`                                                      |
| `postgres` in `compose.prod.yml`    | 1 CPU, 1 GB, `max_connections=100`                                 | Slow queries or refused connections                        |
| `redis-queue` in `compose.prod.yml` | 256 MB, no `maxmemory`                                             | The kernel stops it. The last second of writes can be lost |

- **The queues and the outbox have no limit per organization.** Add one before a tenant can start bulk work, or its backlog delays all the others.
- **A slow listener decides the outbox rate.** Events of one aggregate run in sequence, and one delivery can take `OUTBOX_DISPATCH_TIMEOUT_MS` (30 s).
- **Container limits are a start value.** Change `mem_limit`/`cpus` and `deploy.resources` together.
- **Nothing schedules a database backup.** Read [Backups](./runbook.md#12-backups).

## Connection Pooling

### When you need a pooler

```text
(API_REPLICAS + WORKER_REPLICAS + SCHEDULER_REPLICAS) × DATABASE_POOL_MAX > Postgres max_connections
```

With the defaults (pool of 20, `max_connections=100`) you reach the limit at 5 processes. That is the Swarm default: 2 api, 2 worker, 1 scheduler.

### Sizing formula

```text
required_server_conns = (API_REPLICAS + SCHEDULER_REPLICAS) × DATABASE_POOL_MAX   (through the pooler)
worker_conns          = WORKER_REPLICAS × DATABASE_POOL_MAX                       (direct to Postgres)

pgbouncer default_pool_size  ≥ required_server_conns
pgbouncer reserve_pool_size  = 5
Postgres max_connections     ≥ default_pool_size + reserve_pool_size + worker_conns + 5
```

Example with 10 api, 1 worker, 1 scheduler and `DATABASE_POOL_MAX=5`: `PGBOUNCER_POOL_SIZE=55` and `max_connections` ≥ 70.

### How the app uses the connection strings

- `DATABASE_URL`: the runtime connection of the apps. Point it at the pooler if you have one.
- `DATABASE_DIRECT_URL`: bypasses the pooler for the Prisma CLI, the migration image and the weekly `VACUUM ANALYZE`. Each falls back to `DATABASE_URL`. Without it, the PgBouncer health check returns `skipped`.

### Transaction-mode rules

Do not use session state through the pooler: session-level `SET`, `pg_advisory_lock`, `LISTEN`/`NOTIFY` or temporary tables. Transaction state is safe: `set_config(..., true)`, `SET LOCAL` and `pg_advisory_xact_lock`. Prepared statements need pgbouncer 1.21+ and `MAX_PREPARED_STATEMENTS`, which the overlay sets.

### Option A — Direct connection (boilerplate default)

Set only `DATABASE_URL`.

### Option B — Self-hosted pgbouncer (opt-in overlay)

```bash
docker compose --env-file .env \
  -f docker/compose.yml \
  -f docker/compose.prod.yml \
  -f examples/pgbouncer/compose.pgbouncer.yml \
  up -d
```

The overlay sets both URLs for the api and the scheduler. Set the pool in `.env`:

```bash
PGBOUNCER_POOL_SIZE=30         # connections to Postgres
PGBOUNCER_MAX_CLIENT_CONN=500  # connections from the apps
```

If this one pgbouncer stops, every api replica loses the database. Read [`examples/pgbouncer/`](../examples/pgbouncer/).

### Option C — HA pgbouncer (2× + HAProxy)

Use it for an uptime target of 99.9 % or more. It costs about 150 MB in place of 50 MB. HAProxy marks a failed pgbouncer as down in 4–6 s; the apps see a short connection reset. It does not make PostgreSQL itself highly available: use Patroni, Stolon or a managed service for that.

```bash
docker compose --env-file .env \
  -f docker/compose.yml \
  -f docker/compose.prod.yml \
  -f examples/pgbouncer/compose.pgbouncer.yml \
  -f examples/pgbouncer-ha/compose.pgbouncer-ha.yml \
  up -d
```

Read [`examples/pgbouncer-ha/`](../examples/pgbouncer-ha/).

### Option D — Managed pooler (RDS Proxy, Supavisor, AlloyDB)

```bash
DATABASE_URL=postgresql://api_user:pass@proxy.rds.amazonaws.com:5432/nestjs_db
DATABASE_DIRECT_URL=postgresql://owner:pass@db.rds.amazonaws.com:5432/nestjs_db
```

Use two accounts. The owner of the tables runs the migrations. Each app uses its own role from `docker/postgres/provision-runtime-roles.sh`: row-level security does not bind the owner, so the api and the worker refuse to start with it in production.

### Managed Postgres providers

The migration and `provision-runtime-roles.sh` need an account that owns the database and has `CREATEROLE`. It does not need to be a superuser. `managed-postgres.integration.spec.ts` tests this on PostgreSQL 19, not on the providers themselves.

1. Set `POSTGRES_ADMIN_HOST` and `POSTGRES_ADMIN_PORT`.
2. Run the migration, then `db-grants`, after each release that changes the schema. Until `db-grants` runs, the scheduler cannot read a new table.
3. The notice `pg_stat_statements is not registered` is harmless. To get the statistics, ask the administrator to run `CREATE EXTENSION pg_stat_statements`. For a self-hosted server, use [`examples/postgres-with-stats/`](../examples/postgres-with-stats/).
