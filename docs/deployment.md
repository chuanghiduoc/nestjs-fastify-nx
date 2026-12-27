# Deployment

## Prerequisites

- Docker 24+ and Docker Compose v2
- Access to a container registry (GHCR, ECR, Docker Hub)
- PostgreSQL 19 and Redis 8 in production
- S3-compatible storage (bundled Garage, or an external S3)

## Environment Variables

Copy `.env.example` and fill in production values. See [Environment Variables](environment.md) for the full reference.

Critical variables for production:

```bash
DATABASE_URL=postgresql://user:pass@host:5432/db
REDIS_CACHE_HOST=redis-cache-host
REDIS_QUEUE_HOST=redis-queue-host
BETTER_AUTH_SECRET=<min-32-char-random-string>
NODE_ENV=production
CORS_ORIGINS=https://your-frontend.com
```

## Building Images

The [release workflow](../.github/workflows/release.yml) builds the images when a release pull request merges. A tag that you push by hand publishes nothing.

To build manually:

```bash
# Bake submits both targets (app, migration) as one BuildKit graph. Shared dependency and
# Nx build stages execute once; service-specific production installs run in parallel.
IMAGE_REGISTRY=your-registry IMAGE_NAMESPACE=your-project IMAGE_TAG=latest \
  docker buildx bake -f docker-bake.hcl production --load
```

The wrapper uses the same Bake graph and optionally boots the prod-parity stack:

```bash
./scripts/build-prod.sh  # build images only; no stack is started or stopped
# Optional smoke test: choose a local Docker context and a new project name.
./scripts/build-prod.sh --boot --context default --project nestjs-fastify-nx-smoke-check
# Use local S3 and SMTP fixtures. Stop only the new project with the command printed on success.
```

Smoke boot uses project-specific image tags and checks for both labelled resources and unlabelled name collisions before and after building. The final `compose.prod-smoke-db.yml` overlay points migrations and application roles at the project's own `postgres` service and `nestjs_smoke` database, with fresh credentials, no replica and no seed. Do not use this overlay for a deployment.

## Database Migrations

The boilerplate keeps one migration, `20260501T0000_init`. It creates the full schema, and the boilerplate has
no database with data to keep. `pnpm check:workspace` refuses a second migration until a project
freezes this one.

| File                                         | Who writes it       | Content                                                               |
| -------------------------------------------- | ------------------- | --------------------------------------------------------------------- |
| `prisma/contract.prisma`                     | You                 | Models, checks, partial indexes, row-level security policies          |
| `app/20260501T0000_init/init.sql`            | You                 | SQL that the contract cannot express: triggers, functions, partitions |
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

**A database that ran an earlier `init` does not get the change.** If the contract changed,
`prisma db migrate` stops with `MIGRATION.SIGNATURE_NOT_IN_GRAPH`. If only `init.sql` changed, it
prints "Already up to date" and exits with code 0. Refer to
[The database has a different contract](./runbook.md#5a-the-database-has-a-different-contract).

**Do not run `prisma db update`**, although the error message suggests it. It deletes each table that
the contract does not declare, and the monthly partitions of `audit_logs` are such tables.

### Before your project goes to production

Stop the fold before the first deploy to a database with data to keep:

1. Add `init` and its checksum to `frozenMigrations`. Read [Freeze the migrations that a database ran](./forking.md#freeze-the-migrations-that-a-database-ran).
2. Write each later schema change as a new migration: change `contract.prisma`, then run
   `pnpm db:generate` and `pnpm db:plan --name <slug>`. Prisma writes the migration and does not apply it.
3. Add custom SQL to the new `migration.ts` with `rawSql()`, and run the file with `node` to write
   `ops.json` again. Then run `pnpm db:deploy` to apply it.
4. Do not edit a migration that a database has applied. If a migration is wrong, write a new migration
   that corrects it.

Make each migration additive where possible. To change a column on a live table, expand first,
backfill the data, and then contract in a later release. Do not reset a database that holds data,
and do not edit the tables in its `prisma` schema.

Run migrations **before** you start the API:

```bash
docker run --rm \
  -e DATABASE_URL=postgresql://... \
  ghcr.io/your-org/your-repo/migration:<version>
```

The migration image only seeds the admin user when `RUN_SEED=true` is
set; routine schema deploys leave user data untouched. Pass
`SEED_ADMIN_EMAIL` and `SEED_ADMIN_PASSWORD` only when explicitly opting
in:

```bash
docker run --rm \
  -e DATABASE_URL=postgresql://... \
  -e RUN_SEED=true \
  -e SEED_ADMIN_EMAIL=admin@example.com \
  -e SEED_ADMIN_PASSWORD=<strong-password> \
  ghcr.io/your-org/your-repo/migration:<version>
```

## Docker Compose (Production)

Each runtime connects as its own least-privilege Postgres role, its own Redis credentials and a
bucket-scoped Garage key, so production needs `.env` (compose interpolation: role credentials,
Garage node secrets, Redis passwords, image refs) plus one mode-0600 file per process containing only what
that process uses. `gen-env.sh` writes all five with generated secrets and the right DSN in each —
done by hand it is fifteen credentials and four DSNs, and compose reports only the first missing
variable per run.

`GARAGE_RPC_SECRET`/`GARAGE_ADMIN_TOKEN` stay in `.env` for the `garage` and `garage-init` containers
only; the apps receive `STORAGE_ACCESS_KEY`/`STORAGE_SECRET_KEY`, the bucket-scoped key
`garage-init` imports. `REDIS_CACHE_PASSWORD` reaches only `.env.api`; `REDIS_QUEUE_PASSWORD`
reaches all three app env files.

```bash
./scripts/gen-env.sh --prod     # .env + .env.{api,worker,scheduler,migration}
./scripts/gen-env.sh --check    # list everything still missing, in one pass; also fails when a
                               # per-app file carries a credential that runtime must not hold

./scripts/gen-env.sh --prod --force   # rebuild the per-app files, for example after a new key

# Then replace the placeholders it cannot know: BETTER_AUTH_URL, FRONTEND_BASE_URL,
# CORS_ORIGINS and MAIL_* (worker only) must point at your real hosts before this is exposed.

# Start infrastructure + apps. Use the same three commands to upgrade to a new release: the first
# two run while the previous release serves requests. Stop when one of them fails.
docker compose --env-file .env -f docker/compose.yml -f docker/compose.prod.yml run --rm migration
docker compose --env-file .env -f docker/compose.yml -f docker/compose.prod.yml run --rm --no-deps db-grants
docker compose --env-file .env -f docker/compose.yml -f docker/compose.prod.yml up -d
```

Do not upgrade with `up -d` alone. It removes the containers of the previous release before the
migration starts. If that migration fails, the api, worker and scheduler stay stopped.

`--force` does not change a secret that `.env` already has. It takes the credentials from `.env`,
keeps your other values in each per-app file (hosts, extra keys, and the host and database of
`DATABASE_URL`), and removes the credentials that the runtime must not hold. It copies each file to
`<file>.bak-<timestamp>` first.

### Rotate the generated secrets

`./scripts/gen-env.sh --prod --rotate-secrets` replaces every generated secret in `.env` and in the
per-app files. It asks for confirmation; add `--yes` in a script. All sessions end, and stored OAuth
tokens can no longer be decrypted. If you use an external S3 provider, put its keys back afterwards,
because the command writes new Garage keys.

Postgres reads `POSTGRES_ADMIN_PASSWORD` only when it creates the volume. Set the new password in
the database before you restart the stack, or `migration` and `db-grants` cannot connect:

```bash
./scripts/gen-env.sh --prod --rotate-secrets

# Enter the new POSTGRES_ADMIN_PASSWORD from .env. Use your POSTGRES_ADMIN_USER and POSTGRES_DB.
docker compose --env-file .env -f docker/compose.yml -f docker/compose.prod.yml \
  exec postgres psql -U postgres -d nestjs_db -c '\password'

docker compose --env-file .env -f docker/compose.yml -f docker/compose.prod.yml up -d

# The old storage key still works until you delete it. Its ID is in the .env backup.
docker compose --env-file .env -f docker/compose.yml -f docker/compose.prod.yml \
  exec garage /garage key delete --yes <old STORAGE_ACCESS_KEY>
```

`db-grants` sets the new passwords of the three runtime roles. Delete the `.bak-*` files when the
stack is healthy: they contain the old credentials.

### Compose services

The base `compose.yml` defines the infrastructure services (PostgreSQL, Redis,
Garage) and healthcheck specs for worker/scheduler. The
`compose.prod.yml` requires digest-pinned `APP_IMAGE` and `MIGRATION_IMAGE`:
one `app` image carries the api, worker and scheduler bundles and each service
selects its process with `command:` (`node dist/apps/<service>/main.js`).
It provisions separate database roles after migrations and gives each process
its own env file, preventing the API, worker, scheduler, and migration
containers from inheriting one shared secret set.

The app containers run with a read-only root filesystem and a 64 MiB `/tmp` tmpfs, which is
smaller than one upload batch. The api therefore spools multipart uploads to the `upload_spool`
named volume, mounted at `UPLOAD_SPOOL_DIR=/var/lib/app/upload-spool`. The volume has no size limit
of its own: it lives on the Docker data disk, so keep 400 MiB free per api replica with the default
limits (the formula is under **Upload spool** in [Environment Variables](environment.md)). Nothing
in it outlives a request, so it needs no backup. On Swarm the volume is local to each node.

### One image, three processes

`api`, `worker` and `scheduler` already shared one merged `node_modules` layer,
so they ship as a single `app` image; the deployment units stay separate
containers, which keeps independent scaling, per-service healthchecks and
resource limits:

```bash
docker compose --env-file .env -f docker/compose.yml -f docker/compose.prod.yml \
  up -d --scale worker=4
```

To roll back, pin `APP_IMAGE` to the digest of an earlier release. This moves api,
worker and scheduler together. To roll back **one** service, override only the image of that
service. Keep its `command:`, because every `app` image addresses a service at
`dist/apps/<service>/main.js`:

```yaml
services:
  worker:
    image: ghcr.io/your-org/your-repo/app@sha256:<older-digest>
```

```bash
docker compose --env-file .env \
  -f docker/compose.yml -f docker/compose.prod.yml -f docker/compose.rollback.yml \
  up -d --no-deps worker
```

The other two services keep the current `APP_IMAGE`. Release images are tagged with the version,
`sha-<commit>` and, for stable releases only, `latest`.

### Small VPS: the lite profile

`migration`, `db-grants` and `garage-init` are one-shot containers that exit after boot, and the
observability stack is a separate opt-in overlay, so the steady-state footprint is the three Node
processes plus the data tier. Measured idle with `docker stats` on the production images
(2026-10-23, Docker 29, no traffic):

| Stack                                 | api     | worker  | scheduler | postgres | redis ×2 | garage | ClamAV  | Total       |
| ------------------------------------- | ------- | ------- | --------- | -------- | -------- | ------ | ------- | ----------- |
| `compose.prod.yml`                    | 203 MiB | 189 MiB | 151 MiB   | 47 MiB   | 16 MiB   | 3 MiB  | —       | **609 MiB** |
| `+ compose.malware-scan.yml`          | 247 MiB | 197 MiB | 153 MiB   | 29 MiB   | 16 MiB   | 4 MiB  | 977 MiB | **1.6 GiB** |
| `compose.prod.yml + compose.lite.yml` | 195 MiB | 155 MiB | 156 MiB   | 47 MiB   | 15 MiB   | —      | —       | **568 MiB** |

The scanner is the single largest consumer, which is why it is no longer part of the default stack.
Merging api, worker and scheduler into one _process_ would save roughly one Node baseline
(~150 MiB) but would put the scheduler database role, which bypasses RLS, inside the request
path — see `docs/contributor-gotchas.md` on per-process credentials — so the processes stay separate.
They already share one _image_ (see "One image, three processes").

`compose.lite.yml` is for a single host with 1–2 GiB of RAM:

- **No Garage.** `STORAGE_DRIVER=local` stores objects on the `local_storage` volume, mounted at
  `/var/lib/app/storage` in api, worker and scheduler. Presigned uploads and download URLs are
  served by the api itself (`/api/v1/storage/local/*`, HMAC-signed, expiring), so clients use the
  same `presign → upload → confirm` calls as with S3. Garage and `garage-init` move to the `s3`
  profile and do not start.
- **Tighter limits.** Postgres runs with `shared_buffers=128MB` and `max_connections=40`; each app
  gets a smaller connection pool, lower worker concurrency, a memory cap and a matching
  `--max-old-space-size` so V8 collects garbage before the kernel OOM-kills the container.
- **Single host only.** A local volume cannot be shared across nodes — stay on `s3` for Swarm or
  more than one api replica.

```bash
./scripts/gen-env.sh --prod   # also writes STORAGE_LOCAL_SIGNING_SECRET into .env.api only
export STORAGE_PUBLIC_ENDPOINT=https://api.example.com   # public api origin the browser reaches

docker compose --env-file .env \
  -f docker/compose.yml -f docker/compose.prod.yml -f docker/compose.lite.yml up -d
```

To upgrade, first run the two one-shot commands above (`migration`, then `db-grants`) with the same
three `-f` options.

Compose still interpolates the Garage service definitions, so keep the `GARAGE_*` values that
`gen-env.sh` generates even though the containers never start. Back up the `local_storage` volume
together with Postgres — `stored_files` rows point at its contents.

### Malware scanning (opt-in)

ClamAV is not started by default. To scan every upload before it becomes downloadable, add the
overlay; it starts `malware-scanner` and sets `MALWARE_SCANNER_ENABLED=true` on **both** api and
worker (the api decides whether a confirmed upload waits in `VERIFYING`, the worker runs the scan):

```bash
docker compose --env-file .env \
  -f docker/compose.yml -f docker/compose.prod.yml -f docker/compose.malware-scan.yml up -d
```

To upgrade, first run the two one-shot commands above (`migration`, then `db-grants`) with the same
three `-f` options.

The overlay also stacks on `compose.lite.yml` (the worker scans straight from the local volume),
but budget for it: the scanner alone measured 977 MiB idle, so lite plus scanning needs roughly
1.6 GiB before any upload traffic. On a 1 GiB host, either add memory or run clamd on another
machine instead of adding the overlay: set `MALWARE_SCANNER_ENABLED=true` in `.env.api` and
`.env.worker`, and `MALWARE_SCANNER_HOST`/`MALWARE_SCANNER_PORT` in `.env.worker`.

The overlay limits the scanner to 3 GiB. clamd loads a second copy of the signatures while it
reloads them, so its memory use goes to about 2 GiB for a short time after each signature update.

The overlay sets clamd's `MaxScanTime` to 25 s, below the worker's `MALWARE_SCANNER_TIMEOUT_MS`
(30 s by default), so that clamd reports a scan that ran out of time before the worker stops
waiting. That report is what ends in a rejection once the job's attempts are spent; a connection
that merely goes silent is treated as an outage and retried. If you raise
`MALWARE_SCANNER_TIMEOUT_MS`, raise `CLAMD_CONF_MaxScanTime` with it and keep it a few seconds
lower.

With scanning off, `POST /upload/confirm` and `POST /upload` validate magic bytes inline and
return `READY` with a download URL in the same response, so clients need no status polling. For
Swarm, attach `malware-scanner` to `app-net` when adding the overlay.

## Network Exposure & Port Binding

The base `compose.yml` publishes host ports for Postgres, Redis, and Garage as a
**dev convenience**, bound to `127.0.0.1`. Keep that prefix when you add a port:
a mapping without an address (`5432:5432`) binds `0.0.0.0` _through Docker's own
iptables chain, which bypasses `ufw`/`firewalld`_, so it is internet-reachable on
a public-IP host even behind a "deny" rule. The `compose.prod.yml` overlay
publishes only the api:

| Service                                       | Host port in prod overlay                                     | Reachable by                                                                    |
| --------------------------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| postgres / redis-cache / redis-queue / garage | none — stripped via `ports: !override []`                     | other containers only, by service name (`postgres:5432`, `redis-cache:6379`, …) |
| api                                           | `${API_BIND_HOST:-127.0.0.1}:${API_PORT:-3000}:${PORT:-3000}` | loopback only by default — **not** the public internet                          |

### Exposing the api

Loopback (`127.0.0.1`) by default, so the api is never internet-facing out of
the box. This image is deploy-agnostic — pick whichever fits, nothing else changes:

- **TLS proxy on the host** (nginx/Caddy/…) → `proxy_pass http://127.0.0.1:${API_PORT}`.
- **Proxy or tunnel container on the compose network** → reaches `api:${PORT}` by
  Docker DNS, ignoring the host bind. A `cloudflared`/Tailscale sidecar needs no
  published host port at all — drop `ports:` on the api service entirely.
- **Direct exposure** (managed L4 LB, or none) → set `API_BIND_HOST=0.0.0.0`.

> Docker port publishing **bypasses `ufw`/`firewalld`** — a `0.0.0.0` bind is
> internet-open even behind a host "deny" rule. Gate it with a cloud security
> group or a `DOCKER-USER` iptables rule.

### Swarm

Deploy the stack through `docker compose config` and `swarmify-compose.mjs`. The manager needs the
repository checkout and Node, but no `pnpm install`:

```bash
set -o pipefail
docker compose -p app --env-file .env \
  -f docker/compose.yml -f docker/compose.prod.yml -f docker/compose.swarm.yml \
  config --format json \
  | node scripts/security/swarmify-compose.mjs \
  | docker stack deploy --with-registry-auth -c - app
```

Do not pass the compose files to `docker stack deploy -c` directly: it rejects `mem_limit`, `cpus`
and the `${VAR:+...}` form. Use the stack name as the value of `-p`, because it becomes the prefix of
the network and the volumes. The output of `config` contains every secret, so do not save it. The
header of `compose.swarm.yml` describes the cluster setup and the node labels.

The script also writes `tmpfs` as a mount, because `docker stack deploy` ignores the short key and
gives no warning. Without the mount, the worker and the scheduler cannot write their liveness files.

Swarm ignores `security_opt`. On each node, set `"no-new-privileges": true` in
`/etc/docker/daemon.json` and restart Docker. Without this setting, the containers run without that
protection.

> **Swarm note**: `compose.swarm.yml` publishes the api through the routing mesh
> (`ports: !override` with `mode: ingress`) and strips the data-tier ports the
> same way, so the swarm path is unaffected by `API_BIND_HOST`.
>
> The Swarm overlay also places `db-grants` on the encrypted application
> network. `db-grants` retries because Swarm ignores
> `depends_on` conditions; do not remove that one-shot service or start workers
> before it has completed successfully.
>
> Swarm also starts the api, worker and scheduler together with the `migration`
> task, and the liveness probe that gates the rolling update does not query the
> database. For a release that changes the schema, run `migration` and
> `db-grants` to completion before `docker stack deploy` — the commands are in
> the header of `compose.swarm.yml`. Until the deploy the running release serves
> on the new schema, so the migration has to be additive.
>
> The routing mesh source-NATs every connection, so the api sees an address of
> the `ingress` network (inside `10.0.0.0/8` unless the swarm was initialised
> with another address pool) as the peer for the proxy and for a client that
> reaches the published port directly alike. Put that range in
> `TRUST_PROXY_CIDRS` (`.env.api`) only when the published port is closed to
> everything but the proxy. Otherwise run the proxy as a service on an overlay
> network of its own that only the proxy and the api join, give that network a
> pinned subnet, drop the api's published port, and trust the subnet: a service
> task gets a new address whenever it is rescheduled, so a single address cannot
> be listed.

See also `TRUST_PROXY_CIDRS` under [Scaling](#scaling) — list the proxy addresses
so Fastify resolves `req.ip` from `X-Forwarded-For` correctly.

## Observability

The local observability stack (Prometheus, Grafana, Jaeger, Loki, Alloy and an OTel collector) is an
opt-in overlay. To start it and enable the instrumentation, read
[Observability → Enable the local stack](./observability.md#enable-the-local-stack). The overlay binds
every port to `127.0.0.1` only. On a remote host, use an SSH tunnel (see below).

### Viewing logs & errors on a headless server

A container logs structured JSON to stdout — never to a file inside the container. Docker captures it via the `json-file` driver (rotated `50m × 5` in `compose.prod.yml`). On a server without a desktop, everything below runs in the SSH terminal — no browser needed.

```bash
# Tail one app's logs (JSON, one line per request)
docker compose -f docker/compose.yml -f docker/compose.prod.yml logs -f api

# Trace a single request end-to-end by its id (echoed in the RFC 9457 error body)
docker compose -f docker/compose.yml -f docker/compose.prod.yml logs api | grep 'req-019732db'

# Pretty-print while reading
docker compose -f docker/compose.yml -f docker/compose.prod.yml logs api | npx pino-pretty
```

Typical failure-triage flow:

1. The API error response carries `requestId` (RFC 9457 problem+json) — the user reports it.
2. `grep` that id in `docker compose ... logs` to see the full ordered log chain for the request.
3. Open **Sentry** and filter by the `requestId` tag for the exact stack trace and breadcrumbs.
4. If it is slow rather than broken, copy the `trace_id` from the log line (present once `OTEL_ENABLED=true`) into **Jaeger** to find the offending span.

To open Jaeger/Grafana/Prometheus that run on the remote host, do **not** expose them publicly. Tunnel them to your workstation over SSH:

```bash
# Run on your workstation, then open http://localhost:16686 etc. locally
ssh -L 16686:localhost:16686 -L 3001:localhost:3001 -L 9090:localhost:9090 user@your-server
```

For a team that needs persistent access, put the host on a private network (VPN / Tailscale) or use a managed backend (Grafana Cloud, Sentry SaaS, Datadog). Only expose a dashboard publicly behind TLS **and** authentication, ideally behind a VPN — never a raw public port.

## Release Process

Versioning and the changelog are driven by [Nx Release](https://nx.dev/features/manage-releases)
from your [Conventional Commits](https://www.conventionalcommits.org/) — you never
hand-edit `CHANGELOG.md` or bump `package.json` manually.

1. Merge your work to `main`.
2. Trigger the **Version and Tag** workflow (`.github/workflows/version.yml`,
   `workflow_dispatch`). It bumps the version, writes `CHANGELOG.md`, and pushes the branch
   `release/v{version}`. It does not push to `main`, because `main` requires a pull request
   with `enforce_admins` on and no bypass allowance, so no token can push to it directly. Run it
   with `dry-run: true` first to preview the version without creating anything.

   Then open the job summary of the run and select **Open the release pull request**. Create the
   pull request with the title that the form shows. You can enable auto-merge on it. Merge it
   from your own account: GitHub does not start the tag workflow for a merge that a workflow
   makes with `GITHUB_TOKEN`.

   `pnpm release:dry` previews the same thing locally. `pnpm release` writes and pushes
   directly and will therefore be rejected by branch protection — use the workflow.

   Nx derives the bump from commit types (`feat` → minor, `fix`/`perf`/`refactor`
   → patch, `feat!`/`BREAKING CHANGE` → major; `chore`/`ci`/`test` are hidden).
   The current version is resolved from the last `v*` git tag, and the new version
   is written to the root `package.json`.

3. The merge of that PR triggers [tag-release.yml](../.github/workflows/tag-release.yml): it tags the
   squashed commit that actually landed (a tag made before the squash would point at a commit
   `main` never sees), then calls the release workflow at that exact commit. A retry accepts an
   existing tag only if it still resolves to the same commit. A failed lookup is not treated as
   an absent tag. The call is a `workflow_call`, and the release workflow has no other
   trigger. Thus an image comes only from a commit of `main` that passed CI.

4. The [release workflow](../.github/workflows/release.yml) then does, per app:
   - Builds the image into the runner's local daemon — nothing is published yet.
   - Gates on **Trivy** (HIGH/CRITICAL, fixable only). A failing scan stops here,
     so a vulnerable image is never pushed and never signed.
   - Pushes to GHCR (`ghcr.io/<owner>/<repo>`) by digest, without a tag, with SBOM +
     max-mode SLSA provenance attestations.
   - Signs the pushed digest with **Cosign keyless** (Sigstore Fulcio) — identity
     is the workflow ref, recorded in the public Rekor log — and verifies the signature.

   When both images passed, the `publish-tags` job adds the version tags and `latest` to the
   signed digests. If one image fails, no tag moves. Semgrep does not run here: it runs on each
   pull request (`sast` in `ci.yml`).

5. After publication succeeds, the tag workflow verifies the commit again and creates the GitHub
   Release from this version's changelog section. If the response is lost it checks the existing
   release before retrying.
6. Roll out from your target environment: pull the published tag from GHCR, run
   the migration image against the prod database, then start/restart the
   services. This step is deployment-specific and intentionally left out of CI.

See [docs/security.md](./security.md) for the full scanner inventory and how
to verify a signed tag locally with `cosign verify`.

**Prerequisites:**

- **First release in a fork** — Nx resolves the current version from the last `v*` tag. If your
  fork has no `v*` tag, seed one once: `git tag v0.1.0 && git push origin v0.1.0`. Use the version
  that you want as your baseline. The tag publishes no image. Every later release comes from the
  commits.
- **No release PAT is needed.** The release path goes through a pull request, so the default
  `GITHUB_TOKEN` is sufficient: `version.yml` needs `contents: write` to push the release
  branch, and `tag-release.yml` needs `contents: write` to tag and publish the GitHub Release.
  A person opens and merges the release PR, so the repository setting that lets GitHub Actions
  create pull requests can stay off. A long-lived PAT with push access to `main` would be a
  standing bypass of the branch protection every other change obeys.

## Health Checks

| Endpoint                          | Description                                                                    |
| --------------------------------- | ------------------------------------------------------------------------------ |
| `GET /api/v1/health`              | Full check: DB + memory + Redis (cache & queue)                                |
| `GET /api/v1/health/ready`        | **Readiness probe**: core serving deps only — DB primary + Redis               |
| `GET /api/v1/health/live`         | **Liveness probe**: always 200 if process is up                                |
| `GET /api/v1/health/dependencies` | Deep check (BullMQ + pgbouncer + replica lag) — dashboards/alerts, not a probe |

> Wire the readiness/liveness probes to `/health/ready` and `/health/live` only. Never point a
> Kubernetes probe at `/health/dependencies`: it checks shared infrastructure, so a single
> dependency blip would flip every replica to NotReady at once (see `docs/observability.md`).

Worker and scheduler use file-based liveness probes (`/tmp/worker-alive`, `/tmp/scheduler-alive`), refreshed every 30 seconds.

## Scaling

| Env var                     | Default | Effect                                                                                                                        |
| --------------------------- | ------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `API_REPLICAS`              | `1`     | Number of api containers. Front with any L7 reverse proxy that supports keep-alive + WS upgrade (nginx, Traefik, Caddy, ALB). |
| `WORKER_REPLICAS`           | `1`     | Number of worker containers. BullMQ distributes jobs automatically across all replicas via atomic Redis locks.                |
| `WORKER_EMAIL_CONCURRENCY`  | `5`     | Per-queue parallelism inside each worker replica for email jobs. Effective throughput = concurrency × replicas.               |
| `WORKER_UPLOAD_CONCURRENCY` | `5`     | Per-queue parallelism inside each worker replica for upload-verification jobs.                                                |

> **`API_REPLICAS` and the host port**: `docker compose up` also uses `API_REPLICAS`. The api
> publishes one fixed host port (`API_PORT`), so with `API_REPLICAS` above `1` the second container
> fails with `port is already allocated`. Use Swarm, or remove the published port and put a proxy
> container on the compose network.

Place any L7 reverse proxy in front of the api service that appends the connecting peer's address to `X-Forwarded-For` (or overwrites the header) and proxies WebSocket upgrades. Set `TRUST_PROXY_CIDRS` to the addresses those proxies connect from — the proxy's own address where it is fixed (e.g. `10.0.1.5`), a CIDR range only when nothing but proxies can connect from it — so Fastify and the WebSocket connection limiter resolve the client IP consistently. An address outside the list is treated as the client, so a proxy left out of it makes `req.ip` the proxy itself. An address inside the list has its `X-Forwarded-For` believed, so a range that clients can also connect from lets each of them choose its own `req.ip` and step around every IP-keyed limit. The metrics allowlist intentionally uses the raw TCP peer address because scrapers are expected to connect from the trusted internal network.

> **Important**: Throttler limits (`THROTTLER_LIMIT`, `AUTH_RATE_LIMIT_MAX`) are cluster-wide counters backed by Redis shared state — set them for **total** expected traffic, not per-replica. With `API_REPLICAS=5` and `THROTTLER_LIMIT=100`, each IP is limited to 100 req/min total, not 500.
>
> **Connection pool budget**: `(API_REPLICAS + WORKER_REPLICAS + SCHEDULER_REPLICAS) × DATABASE_POOL_MAX` must stay below your Postgres `max_connections` (100 on a default installation). If replicas × pool would exceed the budget, add PgBouncer in transaction mode in front of Postgres — see [Connection Pooling](#connection-pooling) below.

- **Scheduler**: Multiple replicas are supported through the Redis owner-token lease at `bull:scheduler:leader`; followers keep their cron and outbox loops idle. The production compose file remains at one replica by default to minimize idle resources. A follower tries to take the lease every 10 seconds, so a takeover needs at most the 30-second lease TTL plus 10 seconds.

## Capacity limits

These limits come from the configuration. Nobody measured them under load. Run a load test before
you commit to a throughput value.

| Component                           | Default limit                                                                                                                                                             | What happens at the limit                                                               |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Outbox relay                        | One leader claims at most `OUTBOX_BATCH_SIZE` × `OUTBOX_MAX_BATCHES_PER_TICK` (50 × 20 = 1000) events per poll and dispatches 8 at a time (`OUTBOX_DISPATCH_CONCURRENCY`) | `outbox_lag_seconds` increases. More scheduler replicas give failover, not throughput   |
| Email queue                         | 5 jobs at a time per worker replica, and 100 jobs per minute for all replicas together (`WORKER_EMAIL_LIMITER_MAX`)                                                       | Jobs wait. More worker replicas do not increase the rate limit                          |
| Upload verification queue           | 5 jobs at a time per worker replica (`WORKER_UPLOAD_CONCURRENCY`)                                                                                                         | Files stay in `VERIFYING`                                                               |
| Multipart uploads                   | 4 requests at a time per api process and 2 per user (`UPLOAD_MAX_CONCURRENT_REQUESTS`, `UPLOAD_MAX_CONCURRENT_REQUESTS_PER_USER`)                                         | The api answers `429`                                                                   |
| `postgres` in `compose.prod.yml`    | 1 CPU, 1 GB, `max_connections=100`                                                                                                                                        | Queries become slow, or connections are refused                                         |
| `redis-queue` in `compose.prod.yml` | 256 MB, no `maxmemory`                                                                                                                                                    | The kernel stops the container. The append-only file can lose the last second of writes |

- **The queues and the outbox have no limit per organization.** All organizations share them, so a
  large backlog from one organization delays the others. Add a limit per organization before you let
  a tenant start bulk work, such as a campaign or an import.
- **A slow listener decides the real outbox rate.** Events for one aggregate run in sequence, and a
  listener can hold a dispatch slot for `OUTBOX_DISPATCH_TIMEOUT_MS` (30 s).
- **The container limits are a start value.** Increase them for your load. Compose needs the same
  value in `mem_limit`/`cpus` and in `deploy.resources`.
- **Nothing schedules a database backup.** See [Backups](./runbook.md#12-backups).

## Connection Pooling

### When you need a pooler

```text
(API_REPLICAS + WORKER_REPLICAS + SCHEDULER_REPLICAS) × DATABASE_POOL_MAX > Postgres max_connections
```

The worker and each standby scheduler have their own pool. A default Postgres install
has `max_connections=100`. With `DATABASE_POOL_MAX=20` you hit the limit at 5 processes in
total, which is the Swarm default (2 api, 2 worker, 1 scheduler).

### Sizing formula

```text
required_server_conns = (API_REPLICAS + SCHEDULER_REPLICAS) × DATABASE_POOL_MAX   (through the pooler)
worker_conns          = WORKER_REPLICAS × DATABASE_POOL_MAX                        (direct to Postgres)

pgbouncer default_pool_size  ≥ required_server_conns
pgbouncer reserve_pool_size   = 5   (burst buffer)

Postgres max_connections must be:
  ≥ default_pool_size + reserve_pool_size + worker_conns + 5  (admin headroom)
```

Example — `API_REPLICAS=10`, `WORKER_REPLICAS=1`, `SCHEDULER_REPLICAS=1`, `DATABASE_POOL_MAX=5`:

```text
required = (10 + 1) × 5 = 55, worker_conns = 1 × 5 = 5
→ set PGBOUNCER_POOL_SIZE=55, Postgres max_connections ≥ 70
```

### How the app uses the connection strings

- `DATABASE_URL` is the runtime connection string for the api, the scheduler and the worker. It
  points at the pooler when you deploy one.
- `DATABASE_DIRECT_URL` bypasses the pooler. These consumers use it:
  - `prisma.config.ts`: the Prisma CLI (`db migrate`, `db verify`).
  - `apps/migration`, in the `migration` image: `prisma db migrate`.
  - The weekly `VACUUM ANALYZE` in the scheduler, which needs `SET statement_timeout` and
    `VACUUM` on the same backend. It uses `DATABASE_URL` when `DATABASE_DIRECT_URL` is not set.
- `PgBouncerHealthIndicator` probes the pooler through `DATABASE_URL`. It returns `skipped`
  when `DATABASE_DIRECT_URL` is not set.

### Transaction-mode rules

pgbouncer in transaction mode gives each transaction a server connection and takes it back at the
end of the transaction. Do not use session-scoped state through the pooler:

- session-level `SET`, `pg_advisory_lock` / `pg_advisory_unlock`
- `LISTEN` / `NOTIFY`
- temporary tables

Transaction-scoped state is safe. The tenant binding uses `set_config(..., true)`, which has the
same scope as `SET LOCAL`. Personal-workspace provisioning uses `pg_advisory_xact_lock`. Both end
with the transaction. The `MAX_PREPARED_STATEMENTS` variable in `examples/pgbouncer/compose.pgbouncer.yml` enables the Prisma prepared-statement cache in transaction mode (pgbouncer 1.21 or later).

### Option A — Direct connection (boilerplate default)

No extra service. Set only `DATABASE_URL`. Works until the formula above
exceeds `max_connections`.

### Option B — Self-hosted pgbouncer (opt-in overlay)

```bash
docker compose --env-file .env \
  -f docker/compose.yml \
  -f docker/compose.prod.yml \
  -f examples/pgbouncer/compose.pgbouncer.yml \
  up -d
```

See [`examples/pgbouncer/`](../examples/pgbouncer/) for the full walkthrough,
pool-sizing guide, and the database roles that the pooler serves.

The overlay sets `DATABASE_URL` (pooler) and `DATABASE_DIRECT_URL` (direct Postgres) for the api and
the scheduler, each with its own database role. Set the pool size in `.env`:

```bash
PGBOUNCER_POOL_SIZE=30          # server-side connections to Postgres
PGBOUNCER_MAX_CLIENT_CONN=500   # client-side cap
```

### Option C — HA pgbouncer (2× + HAProxy)

Choose the topology that matches your uptime SLO and operational budget:

| Topology                       | Uptime expectation | Memory cost | When to use                           |
| ------------------------------ | ------------------ | ----------- | ------------------------------------- |
| Direct to Postgres (no pooler) | ~99 %              | 0           | Single replica, dev, very low traffic |
| Single pgbouncer               | ~99.5 %            | ~50 MB      | Most production deployments           |
| 2× pgbouncer + HAProxy         | 99.9 %+            | ~150 MB     | Production with strict SLO            |
| Managed (RDS Proxy, Supavisor) | Provider SLO       | $           | Hosted on the same cloud              |

A single pgbouncer is a single point of failure: if it stops, every API replica loses its database
connection at the same time. HAProxy marks a failed pgbouncer DOWN in 4–6 s and sends new
connections to the other one. Apps see a brief connection reset and no data loss.

Two pgbouncer instances behind HAProxy remove the pooler as a single point of failure. Use this
option for an uptime SLO of 99.9 % or more. See [`examples/pgbouncer-ha/`](../examples/pgbouncer-ha/) for
the full walkthrough, failover verification steps, and production secrets pattern.

```bash
docker compose --env-file .env \
  -f docker/compose.yml \
  -f docker/compose.prod.yml \
  -f examples/pgbouncer/compose.pgbouncer.yml \
  -f examples/pgbouncer-ha/compose.pgbouncer-ha.yml \
  up -d
```

The overlay points the `DATABASE_URL` of the api and the scheduler at HAProxy.

> **Note**: this option addresses pooler availability, NOT Postgres availability.
> For HA Postgres use Patroni, Stolon, or a managed service (RDS Multi-AZ, Cloud SQL HA).

### Option D — Managed pooler (RDS Proxy, Supavisor, AlloyDB)

Point `DATABASE_URL` at the managed pooler endpoint and `DATABASE_DIRECT_URL`
at the direct instance endpoint. No extra compose service needed.

```bash
DATABASE_URL=postgresql://api_user:pass@proxy.rds.amazonaws.com:5432/nestjs_db
DATABASE_DIRECT_URL=postgresql://owner:pass@db.rds.amazonaws.com:5432/nestjs_db
```

Use two different accounts. The owner of the tables runs the migrations. Each app connects with its
own role from `docker/postgres/provision-runtime-roles.sh`. Row-level security does not bind the
owner, so the api and the worker do not start in production with that account.

The migration container and Prisma CLI automatically use `DATABASE_DIRECT_URL`
when set — no code changes required.

### Managed Postgres providers

The administrator of a managed server is usually not a superuser. The migration and
`provision-runtime-roles.sh` need only an account that owns the database and has `CREATEROLE`.

1. Set `POSTGRES_ADMIN_HOST` and `POSTGRES_ADMIN_PORT` to the address of the server. `db-grants` uses
   them. Their defaults are `postgres` and `5432`, the container of the stack.
2. Run the migration, then `db-grants`. Run both again after each release that changes the schema.
   A new table with row-level security shows no rows to the scheduler until `db-grants` runs.
3. If the migration shows the notice `pg_stat_statements is not registered`, ask the administrator of
   the server to run `CREATE EXTENSION pg_stat_statements`. The application does not need it.

`libs/infra/src/database/lib/managed-postgres.integration.spec.ts` runs the migration and the script
with such an account on PostgreSQL 19. The providers themselves are not part of that test.

For self-hosted Postgres, see [`examples/postgres-with-stats/`](../examples/postgres-with-stats/)
for the opt-in compose overlay that enables `shared_preload_libraries` + slow query log.
