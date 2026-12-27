# Environment Variables

Copy `.env.example` to `.env` and fill in the values.

## Database

| Variable                          | Default                                                   | Required    | Description                                                                                                                                                           |
| --------------------------------- | --------------------------------------------------------- | ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`                    | `postgresql://postgres:postgres@localhost:5432/nestjs_db` | Yes         | PostgreSQL connection string. In production, the api and the worker do not start if row-level security does not bind the role (the owner, a superuser or `BYPASSRLS`) |
| `DATABASE_DIRECT_URL`             | —                                                         | No          | Bypasses PgBouncer for migrations; also the feature flag that enables the PgBouncer deep-health check                                                                 |
| `DATABASE_REPLICA_URL`            | —                                                         | No          | Read replica. When set, `PrismaService.dbRead` routes lag-tolerant reads here                                                                                         |
| `DATABASE_REPLICA_POOL_MAX`       | `10`                                                      | No          | Max pool connections against the replica                                                                                                                              |
| `DATABASE_POOL_MAX`               | `20`                                                      | No          | Max pool connections                                                                                                                                                  |
| `DATABASE_POOL_MIN`               | `0`                                                       | No          | Min pool connections                                                                                                                                                  |
| `DATABASE_IDLE_TIMEOUT_MS`        | `10000`                                                   | No          | Idle connection timeout                                                                                                                                               |
| `DATABASE_CONNECTION_TIMEOUT_MS`  | `5000`                                                    | No          | Connection acquire timeout                                                                                                                                            |
| `DATABASE_STATEMENT_TIMEOUT_MS`   | `30000`                                                   | No          | Per-statement timeout. The client stops 5 seconds later if the server does not answer                                                                                 |
| `DATABASE_TX_TIMEOUT_MS`          | `30000`                                                   | No          | Maximum duration of one interactive transaction. Keep it below `idle_in_transaction_session_timeout` (40 s) in `provision-runtime-roles.sh`                           |
| `DATABASE_APPLICATION_NAME`       | `nestjs-fastify-api`                                      | No          | Surfaced in `pg_stat_activity`. The worker and the scheduler default to `nestjs-fastify-worker` and `nestjs-fastify-scheduler`                                        |
| `DB_PASSWORD_FILE`                | —                                                         | No          | Docker/Kubernetes secret file injected into password-less DB URLs                                                                                                     |
| `DATABASE_SLOW_QUERY_MS`          | `200`                                                     | No          | Logs a `warn` (query template + duration, never params) above this threshold                                                                                          |
| `DATABASE_LOG_QUERIES`            | `false`                                                   | No          | Dev only: logs every query at `debug` **with params** (set `LOG_LEVEL=debug` too). Ignored in production                                                              |
| `DB_REPLICATION_LAG_THRESHOLD_MS` | `30000`                                                   | No          | Deep-health threshold for physical replica replay lag                                                                                                                 |
| `POSTGRES_USER`                   | `postgres`                                                | Docker only | DB username for Compose                                                                                                                                               |
| `POSTGRES_PASSWORD`               | `postgres`                                                | Docker only | DB password for Compose                                                                                                                                               |
| `POSTGRES_DB`                     | `nestjs_db`                                               | Docker only | Database name for Compose                                                                                                                                             |
| `POSTGRES_PORT`                   | `5432`                                                    | Docker only | Host port for Compose                                                                                                                                                 |
| `API_DB_USER`                     | `api_user`                                                | Docker only | Role the api connects as. `NOBYPASSRLS` — the request path is RLS-enforced                                                                                            |
| `API_DB_PASSWORD`                 | `api_dev_password`                                        | Docker only | Password for the above; `gen-env.sh` generates a real one                                                                                                             |
| `WORKER_DB_USER`                  | `worker_user`                                             | Docker only | Role the worker connects as. `NOBYPASSRLS`, `SELECT` and `UPDATE` on `stored_files` only                                                                              |
| `WORKER_DB_PASSWORD`              | `worker_dev_password`                                     | Docker only | Password for the above; `gen-env.sh` generates a real one                                                                                                             |
| `SCHEDULER_DB_USER`               | `scheduler_user`                                          | Docker only | Role the scheduler connects as. A policy lets it reach every organization; `MAINTAIN` plus DML on the tables its jobs touch                                           |
| `SCHEDULER_DB_PASSWORD`           | `scheduler_dev_password`                                  | Docker only | Password for the above; `gen-env.sh` generates a real one                                                                                                             |
| `POSTGRES_ADMIN_USER`             | _(unset)_                                                 | Prod only   | Schema owner used by `db-grants` and the migration one-shot. Dev reuses `POSTGRES_USER`                                                                               |
| `POSTGRES_ADMIN_PASSWORD`         | _(unset)_                                                 | Prod only   | Password for the above                                                                                                                                                |
| `POSTGRES_ADMIN_HOST`             | `postgres`                                                | No          | Server that `db-grants` connects to. Set it for a managed PostgreSQL                                                                                                  |
| `POSTGRES_ADMIN_PORT`             | `5432`                                                    | No          | Port of that server                                                                                                                                                   |

## Redis

| Variable                            | Default              | Required | Description                                                                                                                                                                  |
| ----------------------------------- | -------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `REDIS_CACHE_HOST`                  | `localhost`          | Yes      | Cache Redis hostname                                                                                                                                                         |
| `REDIS_CACHE_PORT`                  | `6379`               | Yes      | Cache Redis port                                                                                                                                                             |
| `REDIS_CACHE_PASSWORD`              | `cache_dev_password` | In prod  | `requirepass` for the cache instance. Only the api receives it. Blank leaves the local instance unauthenticated; api env validation refuses to boot in production without it |
| `REDIS_QUEUE_HOST`                  | `localhost`          | Yes      | Queue Redis hostname                                                                                                                                                         |
| `REDIS_QUEUE_PORT`                  | `6380`               | Yes      | Queue Redis port                                                                                                                                                             |
| `REDIS_QUEUE_PASSWORD`              | `queue_dev_password` | In prod  | `requirepass` for the queue instance. Issued to api, worker and scheduler. Required in production by all three validators                                                    |
| `REDIS_QUEUE_PREFIX`                | `bull`               | No       | BullMQ key prefix                                                                                                                                                            |
| `REDIS_PUBSUB_DB`                   | `2`                  | No       | Redis DB index for the connection leases of the WebSocket gateway. Redis pub/sub ignores the index, so give each deployment its own Redis                                    |
| `WS_CONNECTION_LIMIT_PER_IP`        | `50`                 | No       | Maximum active WebSocket leases per resolved client IP                                                                                                                       |
| `WS_SESSION_REVALIDATE_MS`          | `60000`              | No       | Recheck active sessions and renew socket leases; max 5 minutes                                                                                                               |
| `WS_SESSION_REVALIDATE_CONCURRENCY` | `20`                 | No       | Session checks that run at the same time in one api process                                                                                                                  |
| `WS_MESSAGE_RATE_LIMIT_MAX`         | `60`                 | No       | Messages that one socket can send in one window                                                                                                                              |
| `WS_MESSAGE_RATE_LIMIT_WINDOW_MS`   | `10000`              | No       | Length of that window                                                                                                                                                        |

Queue producers and raw commands have a two-second connection, socket and command timeout. They reconnect in the background but never buffer work for replay while Redis is offline. The worker and scheduler open their command clients eagerly; command errors go to the caller, not to a raw reconnect log. Leader election runs as soon as the command client is ready, at startup and after each reconnect, and then every ten seconds. A leader that loses one renewal takes its own lease back on the next election. Producer-only options are applied to a copy of the connection settings so blocking workers and QueueEvents keep BullMQ's normal startup and version checks. If graceful close fails or times out during shutdown (including offline OpenAPI export), owned producers fall back to a bounded disconnect.

## Storage (S3-compatible)

| Variable                               | Default                      | Required             | Description                                                                                                                                                                                                                                                                                                        |
| -------------------------------------- | ---------------------------- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `STORAGE_DRIVER`                       | `s3`                         | No                   | `s3` (Garage, AWS S3, any S3-compatible service) or `local` (files on a volume shared by api, worker and scheduler — single host only)                                                                                                                                                                             |
| `STORAGE_LOCAL_ROOT`                   | `storage`                    | No                   | Directory the `local` driver writes to. Containers mount the shared volume at `/var/lib/app/storage`                                                                                                                                                                                                               |
| `STORAGE_LOCAL_SIGNING_SECRET`         | _(unset)_                    | Prod (api, `local`)  | HMAC key (≥ 32 chars) for `local` presigned upload and download URLs. Only the api signs, so worker and scheduler must not receive it                                                                                                                                                                              |
| `STORAGE_ENDPOINT`                     | `http://localhost:9000`      | Yes                  | S3-compatible endpoint (app → storage)                                                                                                                                                                                                                                                                             |
| `STORAGE_PUBLIC_ENDPOINT`              | _(unset)_                    | Prod (api, `local`)  | `local` driver: the public api origin the browser uploads to and downloads from. `s3` driver: browser-facing endpoint for presigned URLs; set when the app reaches storage at an internal hostname (e.g. `http://garage:3900` in containers) the browser can't resolve                                             |
| `STORAGE_ACCESS_KEY`                   | `GK000000000000000000000000` | Yes (rotate in prod) | Access key. The default is the value of `.env.example`; production refuses it. Against the bundled Garage this is the bucket-scoped key `garage-init` imports, and it must be `GK` + 24 hex chars. Garage never re-imports an id, so rotating the secret means issuing a new id                                    |
| `STORAGE_SECRET_KEY`                   | `000…0001` (64 hex)          | Yes (rotate in prod) | Secret key for the above; 64 hex chars for Garage                                                                                                                                                                                                                                                                  |
| `STORAGE_BUCKET`                       | `uploads`                    | Yes                  | Default bucket name                                                                                                                                                                                                                                                                                                |
| `STORAGE_REGION`                       | `us-east-1`                  | No                   | Region used for request signing. It must match what the backend expects — the bucket region on real AWS S3, or whatever a self-hosted backend was configured with (the bundled Garage is configured with `us-east-1` in `docker/garage/garage.toml`). A mismatch fails signing with `AuthorizationHeaderMalformed` |
| `STORAGE_ORPHAN_EXPIRY_DAYS`           | `1`                          | No                   | Scheduler, `local` driver: age at which an unconfirmed object under `uploads/` is deleted                                                                                                                                                                                                                          |
| `STORAGE_FORCE_PATH_STYLE`             | `true`                       | No                   | Path-style addressing (`endpoint/bucket/key`), which every self-hosted backend serves. Set `false` against real AWS S3, which documents virtual-hosted-style as the supported form                                                                                                                                 |
| `STORAGE_CHECKSUM_MODE`                | `WHEN_SUPPORTED`             | No                   | `WHEN_SUPPORTED` lets the SDK attach `x-amz-checksum-crc32` to every upload (AWS S3 and Garage accept it). `WHEN_REQUIRED` stops sending it for backends that reject the header — older Ceph RGW, Backblaze B2, some gateways                                                                                      |
| `UPLOAD_PRESIGN_EXPIRES_SECONDS`       | `300`                        | No                   | Presigned POST policy lifetime (60–3600 seconds)                                                                                                                                                                                                                                                                   |
| `STORAGE_DOWNLOAD_URL_EXPIRES_SECONDS` | `3600`                       | No                   | Signed download URL lifetime (60–86400 seconds)                                                                                                                                                                                                                                                                    |
| `MALWARE_SCANNER_ENABLED`              | `false`                      | No                   | Enable ClamAV scanning before an upload can become `READY`. Off by default; `docker/compose.malware-scan.yml` turns it on for api and worker                                                                                                                                                                       |
| `MALWARE_SCANNER_HOST`                 | `localhost`                  | No                   | ClamAV daemon host (production worker uses the internal `malware-scanner` service)                                                                                                                                                                                                                                 |
| `MALWARE_SCANNER_PORT`                 | `3310`                       | No                   | ClamAV TCP port                                                                                                                                                                                                                                                                                                    |
| `MALWARE_SCANNER_TIMEOUT_MS`           | `30000`                      | No                   | Idle time on the scanner connection before the job fails and is retried; the file stays quarantined. Keep clamd's `MaxScanTime` below it (scan timeouts, below)                                                                                                                                                    |
| `MALWARE_SCANNER_MAX_BYTES`            | `2147483648`                 | No                   | Objects of this size or larger are published with `scanOutcome=SKIPPED_TOO_LARGE` instead of being sent to the scanner. The default is ClamAV's internal 2 GiB per-file ceiling, past which it skips the file — and, without `AlertExceedsMax`, reports it clean                                                   |

**Upload pattern** — clients call `POST /api/v1/upload/presign` to receive a
short-lived (5 min) S3 presigned-POST policy, upload the bytes browser→S3
directly, then call `POST /api/v1/upload/confirm` so the server HEADs the
object and verifies size + MIME via magic-byte detection
(`libs/modules/src/upload/domain/file-signature.ts`). The
allow-list is hard-coded to `image/jpeg`, `image/png`, `image/gif`,
`image/webp`, `application/pdf`. Both the multipart parser and the presign
policy honour `UPLOAD_MAX_FILE_BYTES` so the two layers reject at the same
threshold.

Confirmed objects are tracked in `stored_files`: `FINALIZING` before the S3 copy, then — with
`MALWARE_SCANNER_ENABLED=true` — `VERIFYING`, then a BullMQ job, and `READY` or `REJECTED` in the
worker. If the queue refuses the job, a scheduled command adds it again within a minute. With scanning off (the default), confirm checks the magic bytes inline
and returns `READY` with a download URL in the same response, so a client needs no polling.
`POST /api/v1/upload` and `/upload/batch` return no download URL: an `Idempotency-Key` can replay
their response for 24 hours, but a signed URL expires in one hour. Read the URL from
`GET /api/v1/upload/{id}`.

With `STORAGE_DRIVER=local` the same three calls work unchanged: the presigned policy points at
`POST /api/v1/storage/local/uploads` (a multipart form, fields first and the `file` part last,
exactly as with S3) and download URLs at `GET /api/v1/storage/local/objects`. Both routes are
public and authorised by an HMAC signature with an expiry instead of a session. Unconfirmed staging
objects under `uploads/` are deleted by the scheduler after `STORAGE_ORPHAN_EXPIRY_DAYS`, which is
what the Garage lifecycle rule does for `s3`.
The scheduler removes stale records, committed objects belonging to deleted users,
and objects rejected by verification.

`READY` on its own does not mean the object was scanned. Every scanner has a size ceiling — ClamAV
skips anything past 2 GiB — so `stored_files.scanOutcome` records which happened: `CLEAN` for an
object the scanner actually inspected, `SKIPPED_TOO_LARGE` for one published without inspection.
Anything treating `READY` as "virus-checked" must read `scanOutcome` too; the file endpoints
return it for that reason.

An object within the size ceiling that makes the scanner give up part-way — an archive nested too
deep, with too many entries, or expanding past the scan limit (`Heuristics.Limits.Exceeded.*`) — is
rejected and deleted like an infected one. Keep `MALWARE_SCANNER_MAX_BYTES` at or below clamd's
`MaxFileSize` and `MaxScanSize`, or a plain file between the two limits is rejected too. Keep it at or
below `StreamMaxLength` too: past that limit clamd closes the stream, and the file is published as
`SKIPPED_TOO_LARGE`, without a scan.

A scan that runs out of time (`MaxScanTime`) is not a verdict: the job fails and is retried. When
the job's last attempt runs out of time too, the object is rejected with the failure reason
`Malware scan ran out of time on the last attempt` and deleted, rather than scanned again every
minute without an end. The queue counts attempts whatever made
the earlier ones fail, and a job the scheduler re-drives after they are spent is on its last
attempt every time. Only clamd's own `MaxScanTime` reply counts. A scanner or storage outage — a
refused connection, or one that stays silent past `MALWARE_SCANNER_TIMEOUT_MS` — is not a scan
timeout: the job keeps failing and the scheduler keeps re-driving it, as before. clamd must
therefore answer before the worker stops waiting: keep `MaxScanTime` a few seconds below
`MALWARE_SCANNER_TIMEOUT_MS` (the overlay sets 25 s against the 30 s default) and raise the two
together.

**Which backend to run.** The stack bundles Garage. The adapter is plain S3, so you can point `STORAGE_ENDPOINT` at another backend.
The backend must implement the three operations that the upload flow uses.

| Operation                                      | Used for                                                  |
| ---------------------------------------------- | --------------------------------------------------------- |
| `PostObject` (presigned POST policy)           | The browser uploads bytes directly, under a size/MIME cap |
| `CopyObject` with `x-amz-copy-source-if-match` | Confirm promotes the exact bytes that were verified       |
| `GetObject` with `Range`                       | Magic-byte inspection without downloading the object      |

Measured against a live container of each, running that flow end to end:

| Backend                    | POST policy | `CopySourceIfMatch` | `Range` | SDK CRC32 | Licence    | Upstream         |
| -------------------------- | ----------- | ------------------- | ------- | --------- | ---------- | ---------------- |
| AWS S3                     | yes         | yes                 | yes     | yes       | commercial | —                |
| SeaweedFS                  | yes         | enforced            | yes     | yes       | Apache-2.0 | active           |
| Garage 2.x                 | yes         | enforced            | yes     | yes       | AGPL-3.0   | active           |
| MinIO `RELEASE.2025-09-07` | yes         | enforced            | yes     | yes       | AGPL-3.0   | images withdrawn |
| Cloudflare R2              | **no**      | **no**              | yes     | n/a       | commercial | active           |

"enforced" means a stale ETag was actually refused with `PreconditionFailed`, not merely accepted
and ignored — a guard that silently passes is worse than none.

**Cloudflare R2 does not work with this flow as written.** It implements neither `PostObject` nor
`x-amz-copy-source-if-match` ([R2 S3 API compatibility](https://developers.cloudflare.com/r2/api/s3/api/)).
Using it means switching presign to a `PUT` URL and replacing the ETag guard — a code change, not a
configuration change.

Two smaller differences to plan for: Garage implements only the `Expiration` and
`AbortIncompleteMultipartUpload` lifecycle actions, which is all the orphan-expiry rule needs, and
SeaweedFS needs its own bucket creation and orphan-expiry setup instead of the bundled `garage-init`
one-shot. Neither accepts a `tagging` field inside a POST policy, which is why staging objects are separated by the
`uploads/` key prefix and the lifecycle rule filters on that prefix rather than on a tag.

## Authentication (Better Auth)

Auth is handled by [Better Auth](https://www.better-auth.com/) using cookie
sessions backed by Postgres. There are no JWT secrets — Better Auth derives
session tokens from `BETTER_AUTH_SECRET` and stores them in the `Session`
table. Credentials live in the `Account` table (provider `credential`,
scrypt-hashed via `better-auth/crypto`).

| Variable             | Default                                                                        | Required   | Description                                                                                                                                                                                                          |
| -------------------- | ------------------------------------------------------------------------------ | ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `BETTER_AUTH_SECRET` | —                                                                              | Yes        | Min 32 chars; signs cookies and derives session tokens                                                                                                                                                               |
| `BETTER_AUTH_URL`    | —                                                                              | Prod       | Public origin used to build cookie scope and trusted-origin list                                                                                                                                                     |
| `FRONTEND_BASE_URL`  | dev: falls back to `BETTER_AUTH_URL` w/ warning; **prod: boot fails if unset** | Yes (prod) | SPA origin that renders `/reset`, `/verify-email`, `/delete-account` pages. The SPA pulls `?token=` from the URL, shows a form, and POSTs to the matching `/api/auth/*` endpoint. Backend has no UI for these flows. |
| `CORS_ORIGINS`       | —                                                                              | Prod       | Comma-separated allowed origins; required for cookie-bearing CORS and Socket.io upgrades. Also the only cross-site origins allowed to send a state-changing request                                                  |

### Social login (OAuth)

Optional. Each provider activates only when **both** its `*_CLIENT_ID` and `*_CLIENT_SECRET` are set — otherwise it stays disabled. Register the callback `${BETTER_AUTH_URL}/api/auth/callback/<provider>` in the provider's console. The frontend triggers login via `signIn.social({ provider, callbackURL })`; the API renders no OAuth UI. Account linking relies on Better Auth's provider verified-email signal; no provider is listed in `accountLinking.trustedProviders`, because that option bypasses the verification requirement.

| Variable                                        | Default | Required | Description              |
| ----------------------------------------------- | ------- | -------- | ------------------------ |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`     | —       | No       | Enables Google sign-in   |
| `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET`     | —       | No       | Enables GitHub sign-in   |
| `FACEBOOK_CLIENT_ID` / `FACEBOOK_CLIENT_SECRET` | —       | No       | Enables Facebook sign-in |

## Application

| Variable              | Default                 | Required | Description                                                                                                                                           |
| --------------------- | ----------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NODE_ENV`            | `development`           | No       | `development` or `production`                                                                                                                         |
| `PORT`                | `3000`                  | No       | HTTP port                                                                                                                                             |
| `API_BASE_URL`        | `http://localhost:3000` | No       | Origin the generated Axios client targets from SSR/Node. Origin only — the generated operations already carry `/api/v1`, so a path here is sent twice |
| `TRUST_PROXY_CIDRS`   | _(empty)_               | No       | Comma-separated IPs/CIDRs/presets whose `X-Forwarded-For` is trusted; empty trusts no proxy. List only addresses a client cannot connect from         |
| `TZ`                  | `UTC`                   | No       | IANA timezone resolved by Node (requires `tzdata` in the image). Postgres is pinned to UTC in compose regardless — the schema stores naive timestamps |
| `THROTTLER_ENABLED`   | `true`                  | No       | Toggle the global rate limiter                                                                                                                        |
| `THROTTLER_LIMIT`     | `100`                   | No       | Requests per window. WebSocket handshakes have a separate counter with this limit, or `WS_CONNECTION_LIMIT_PER_IP` if it is larger                    |
| `THROTTLER_TTL`       | `60`                    | No       | Window length in seconds                                                                                                                              |
| `THROTTLER_FAIL_OPEN` | `true`                  | No       | Permit general API traffic during throttler Redis outages                                                                                             |

## Rate Limiting & Request Body Limits

Two-tier auth rate limit (Auth0/Cognito pattern). Every `/api/auth/*` route is limited by the
client network (the IPv4 address, or the IPv6 /64 for IPv6). The STRICT routes
(`sign-in/email`, `sign-up/email`, `request-password-reset`, `reset-password`,
`send-verification-email`, `change-password`, `change-email`, `verify-password`, `delete-user` and each
`two-factor/*` route) allow
`AUTH_IP_RATE_LIMIT_MAX` per `AUTH_RATE_LIMIT_WINDOW_MS`; the LOOSE limit covers every other route,
including `sign-out`, `get-session`, `revoke-session` and `organization/invite-member`, and allows
`AUTH_SESSION_RATE_LIMIT_MAX` per `AUTH_SESSION_RATE_LIMIT_WINDOW_MS`.

On top of that, the routes that name an address in the body (`sign-in/email`, `sign-up/email`,
`request-password-reset`, `send-verification-email`, `organization/invite-member` and `change-email`)
have a per-route account bucket: `AUTH_RATE_LIMIT_MAX` requests per `AUTH_RATE_LIMIT_WINDOW_MS` for
one normalized address. The address is the `email` field, or `newEmail` on `change-email`, trimmed
and lower-cased. The bucket counts every request that the network limit admitted and whose JSON body
carries the field, whatever the endpoint then answers; only a successful sign-in clears its own
bucket. An exhausted account bucket answers 429.

A stranger can exhaust the sign-in bucket of any address. To keep the owner in, a browser that signs
in, signs up or resets the password gets a signed `known_device` cookie for that address, and its
sign-in attempts count in a bucket of its own. An owner on a new device can reset the password to get
the cookie. A client that keeps no cookies uses the shared bucket. A change of `BETTER_AUTH_SECRET`
makes each device unknown again, and it makes the two-factor secrets unreadable: read
[Two-factor sign-in](./authentication-flow.md#two-factor-sign-in) before you change it.

When the Redis of the account bucket is unavailable the request answers 503 unless
`AUTH_RATE_LIMIT_FAIL_OPEN` is set. The email change flow is described in
[authentication-flow.md](./authentication-flow.md#an-email-change-link-is-accepted-once).

Both network limits are enforced by `@fastify/rate-limit` because `reply.hijack()` bypasses the
NestJS ThrottlerGuard.

| Variable                                  | Default       | Required | Description                                                                                                                                                       |
| ----------------------------------------- | ------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AUTH_RATE_LIMIT_MAX`                     | `5`           | No       | Account bucket: max requests per window, per route, for one normalized address (`email`; `newEmail` on `change-email`); a successful sign-in resets its own count |
| `AUTH_IP_RATE_LIMIT_MAX`                  | `50`          | No       | STRICT: max requests per window, per STRICT route, for one client network (IPv4 address or IPv6 /64)                                                              |
| `AUTH_RATE_LIMIT_WINDOW_MS`               | `900000`      | No       | Window in milliseconds of the STRICT network limit and of the account bucket (15 min default)                                                                     |
| `AUTH_SESSION_RATE_LIMIT_MAX`             | `60`          | No       | LOOSE: max requests per window on every other `/api/auth/*` route, including `organization/invite-member` (per client network)                                    |
| `AUTH_SESSION_RATE_LIMIT_WINDOW_MS`       | `60000`       | No       | LOOSE window in milliseconds (60 sec default)                                                                                                                     |
| `AUTH_RATE_LIMIT_FAIL_OPEN`               | `false`       | No       | Allow requests when the Redis of the account bucket is unavailable; default fails closed with 503                                                                 |
| `HTTP_BODY_LIMIT_BYTES`                   | `1048576`     | No       | Max raw JSON request body size (1 MB default)                                                                                                                     |
| `UPLOAD_MAX_FILE_BYTES`                   | `10485760`    | No       | Max multipart file size (10 MB default); pinned in S3 presigned-POST policy                                                                                       |
| `UPLOAD_MAX_FILES`                        | `10`          | No       | Max files in one multipart request                                                                                                                                |
| `UPLOAD_MAX_TOTAL_BYTES`                  | `1073741824`  | No       | Max size of all files in one multipart request (1 GiB)                                                                                                            |
| `UPLOAD_MAX_ORGANIZATION_BYTES`           | `10737418240` | No       | Max size of all files of one organization (10 GiB). A deleted file counts until the purge removes it                                                              |
| `UPLOAD_MAX_CONCURRENT_REQUESTS`          | `4`           | No       | Multipart requests that one api process handles at the same time                                                                                                  |
| `UPLOAD_MAX_CONCURRENT_REQUESTS_PER_USER` | `2`           | No       | The same limit for one user                                                                                                                                       |
| `UPLOAD_REQUEST_TIMEOUT_MS`               | `900000`      | No       | Maximum duration of one multipart request (15 min)                                                                                                                |
| `UPLOAD_SPOOL_DIR`                        | _(unset)_     | No       | Absolute directory multipart uploads are spooled to; unset uses the OS temp directory (see below)                                                                 |
| `UPLOAD_STALL_WINDOW_MS`                  | `30000`       | No       | Aborts a multipart upload that sends less than 64 KiB in one window (1000 to 900000)                                                                              |
| `HTTP_MAX_EVENT_LOOP_DELAY_MS`            | `1000`        | No       | `@fastify/under-pressure` load-shed threshold; over this the API replies 503                                                                                      |

A JSON or form body can hold at most 1,000 fields, nested fields and list items included. A larger body
gets a `413` before validation starts.

**Upload spool.** The api writes each multipart file to disk before streaming it to storage and
keeps it until the response ends, so the spool must hold `UPLOAD_MAX_FILE_BYTES` ×
`UPLOAD_MAX_FILES` (10) for every upload an api process admits at once
(`UPLOAD_MAX_CONCURRENT_REQUESTS`, 4): 400 MiB with the defaults, per replica. `compose.prod.yml`
mounts the `upload_spool` volume at `UPLOAD_SPOOL_DIR` for this, because the 64 MiB `/tmp` tmpfs
there is smaller than one batch and counts against the container memory limit. A spool with no
space left answers `503` with `Retry-After` instead of failing the request with a `500`. The
directory must exist and be writable by the api process. Files a crashed process left behind are
removed, when the next upload arrives, once they are older than twice `UPLOAD_REQUEST_TIMEOUT_MS`;
that sweep runs only when `UPLOAD_SPOOL_DIR` is set.

For a legal document, `content` can occupy at most 1,000,000 UTF-8 bytes after JSON escaping, excluding the surrounding quotes. The default 1 MiB HTTP limit leaves space for the request envelope. A lower `HTTP_BODY_LIMIT_BYTES` still applies to the entire request and can return HTTP 413 before field validation.

## Resilience & Idempotency

The server stops waiting for a request that has not fully arrived after
`UPLOAD_REQUEST_TIMEOUT_MS` plus 30 seconds (Node `requestTimeout`), so a client
that stalls mid-body cannot hold a socket open indefinitely. The bound follows the
upload timeout because a multipart upload is the longest legitimate request.

`HTTP_REQUEST_TIMEOUT_MS` caps handler execution via a global `TimeoutInterceptor`
— a hung `await` is aborted with a `504` (RFC 9457 `request_timeout`) so it can't
pin a worker. Node cannot cancel the orphaned promise, so the background work still
finishes; the client just stops waiting.

Redis commands on the request path (throttler, auth rate limit, idempotency, Bull Board
budget, WebSocket connection lease) wait at most one second for a reply. A Redis that
accepts connections but does not answer is then treated like one that is down: the
command fails and each feature applies its outage policy (`THROTTLER_FAIL_OPEN`,
`AUTH_RATE_LIMIT_FAIL_OPEN`, idempotency fails open, Bull Board fails closed).

Idempotency-Key replay (Stripe pattern) protects mutating `/api/v1/*` requests. A
client sends `Idempotency-Key: <opaque>`; the first response (2xx) is cached in
Redis (cache DB 5) and replayed byte-for-byte on retries, with an
`Idempotent-Replayed: true` header. Reuse with a different body → `422`
(`idempotency_key_mismatch`); a still-in-flight duplicate → `409`
(`idempotency_key_conflict`). `POST /api/v1/api-keys` returns a secret, so its response is not
stored: a retry after a success → `409` (`idempotency_key_consumed`). A Redis outage fails **open** (the write proceeds
without protection). A 4xx response releases the lock so that the client can retry.
A 5xx response keeps the key pending until `IDEMPOTENCY_LOCK_TTL_SECONDS` elapses, because
the write can be committed already. A multipart upload holds the key for
`UPLOAD_REQUEST_TIMEOUT_MS` + 30 seconds while it runs, and a 5xx response shortens that time to
`IDEMPOTENCY_LOCK_TTL_SECONDS`. Do not use this layer to deduplicate payments or
webhooks: see [HTTP Idempotency](./code-standards.md#http-idempotency--request-timeout).

| Variable                       | Default | Required | Description                                                                        |
| ------------------------------ | ------- | -------- | ---------------------------------------------------------------------------------- |
| `HTTP_REQUEST_TIMEOUT_MS`      | `30000` | No       | Handler execution cap; `504` on breach. `0` disables. Keep below the lock TTL (ms) |
| `IDEMPOTENCY_ENABLED`          | `true`  | No       | Toggles the Idempotency-Key plugin                                                 |
| `IDEMPOTENCY_TTL_SECONDS`      | `86400` | No       | How long a completed response stays replayable (24h, matches Stripe)               |
| `IDEMPOTENCY_LOCK_TTL_SECONDS` | `60`    | No       | In-flight lock lifetime; MUST exceed `HTTP_REQUEST_TIMEOUT_MS` (validated on boot) |

## Error documentation

| Variable              | Default              | Required | Description                                                                                                                                                                                                                                                                                                                                                                           |
| --------------------- | -------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ERROR_DOCS_BASE_URL` | `/errors` (relative) | No       | Base URL used to build the `type` field of RFC 9457 Problem Details responses (`<base>/<code-with-dashes>`). Left unset, the api serves the documentation itself at `/errors` and `/errors/<slug>`, which is what RFC 9457 §3.1.1 expects the URI to resolve to. Point it at an absolute URL only if you publish those pages elsewhere — the built-in ones stay reachable either way. |

## Mail (SMTP)

Only the worker sends mail, so only the worker reads these variables.

| Variable             | Default               | Required                   | Description                                          |
| -------------------- | --------------------- | -------------------------- | ---------------------------------------------------- |
| `MAIL_HOST`          | `localhost`           | Yes (real host in prod)    | SMTP host; must point at a real server in production |
| `MAIL_PORT`          | `1025`                | Yes                        | SMTP port                                            |
| `MAIL_USER`          | —                     | No                         | SMTP username                                        |
| `MAIL_PASSWORD`      | —                     | No                         | SMTP password                                        |
| `MAIL_IGNORE_TLS`    | `true`                | No                         | Skip STARTTLS (Mailpit/dev only)                     |
| `MAIL_SECURE`        | `false`               | No                         | Use TLS on connect (port 465)                        |
| `MAIL_REQUIRE_TLS`   | `false`               | No                         | Force STARTTLS upgrade                               |
| `MAIL_DEFAULT_EMAIL` | `noreply@example.com` | Yes (real address in prod) | Default `From:` address                              |
| `MAIL_DEFAULT_NAME`  | `No Reply`            | No                         | Default `From:` display name                         |

> **Prod TLS rule.** In production the env validator requires TLS (`MAIL_IGNORE_TLS=false` **and** one of `MAIL_SECURE`/`MAIL_REQUIRE_TLS`) **only when `MAIL_USER` is set** — the rule protects SMTP credentials, and a no-auth relay (e.g. a local Mailpit in the prod-parity smoke) sends nothing secret in plaintext. Set real credentials + TLS for any production SMTP that authenticates.

> **Unreachable SMTP.** The worker gives each SMTP session 10 seconds to get through the DNS lookup, the TCP connect, the greeting and the STARTTLS upgrade; a relay that needs longer fails the attempt and the job retries through the queue. Startup does not wait for SMTP: the transport is verified in the background and a failure is logged as `SMTP transport verification failed`, so an unreachable relay cannot keep the worker, and the upload scanning it also runs, from starting.

## Seeding

| Variable                   | Default              | Required     | Description                                                                                                                                                                                                            |
| -------------------------- | -------------------- | ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `RUN_SEED`                 | `false`              | No           | When `true`, the migration container runs `prisma/seed.mjs` after `prisma db migrate`                                                                                                                                  |
| `SEED_ADMIN_EMAIL`         | —                    | When seeding | Admin email; the seed creates a `User` + `Account` row pair                                                                                                                                                            |
| `SEED_ADMIN_PASSWORD`      | —                    | When seeding | Admin password, scrypt-hashed via `better-auth/crypto`                                                                                                                                                                 |
| `MIGRATION_MAX_ATTEMPTS`   | `10`                 | No           | Cold-start retry count for `prisma db migrate`                                                                                                                                                                         |
| `MIGRATION_RETRY_DELAY_MS` | `1500`               | No           | Non-blocking delay between migration attempts                                                                                                                                                                          |
| `PGOPTIONS`                | `-c lock_timeout=5s` | No           | Session options of the migration. A statement that waits longer for a table lock stops, and the migration starts again. Set it to an empty value for `CREATE INDEX CONCURRENTLY`, which must wait for old transactions |

## Eventing & Outbox

| Variable                       | Default  | Required | Description                                                                                                                                                                                  |
| ------------------------------ | -------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `OUTBOX_TX_TIMEOUT_MS`         | `30000`  | No       | Outbox interactive tx timeout (30 sec). Keep it below the 40 s limit that `provision-runtime-roles.sh` sets                                                                                  |
| `OUTBOX_POLL_INTERVAL_MS`      | `1000`   | No       | Relay polling cadence                                                                                                                                                                        |
| `OUTBOX_BATCH_SIZE`            | `50`     | No       | Max events claimed per batch. A full batch makes the relay claim the next batch in the same poll                                                                                             |
| `OUTBOX_MAX_BATCHES_PER_TICK`  | `20`     | No       | Max batches claimed in one poll. Bounds one drain so shutdown and leadership checks run. The next poll continues the backlog                                                                 |
| `OUTBOX_DISPATCH_CONCURRENCY`  | `8`      | No       | Listeners that the relay runs at the same time, for different aggregates                                                                                                                     |
| `OUTBOX_DISPATCH_TIMEOUT_MS`   | `30000`  | No       | Time limit for one delivery. A delivery that takes longer counts as a failed attempt                                                                                                         |
| `OUTBOX_MAX_ATTEMPTS`          | `10`     | No       | Retry budget before an event is parked. Give the api and the scheduler the same value: the api uses it to report parked rows as `outbox_parked_events` instead of `outbox_lag_seconds`       |
| `OUTBOX_RETRY_BASE_MS`         | `2000`   | No       | Backoff base. A failed row waits `min(BASE × 2^attempts, MAX)`, where `attempts` is the **pre-increment** count — so the wait after the Nth attempt is `BASE × 2^(N-1)`                      |
| `OUTBOX_RETRY_MAX_MS`          | `300000` | No       | Backoff cap (5 min). At the defaults the 1st and 10th attempts are **~13.5 min** apart instead of ~10 s. The delay stamped by the 10th attempt is never consumed — the row is already parked |
| `OUTBOX_RETENTION_DAYS`        | `7`      | No       | Age after which a **processed** row is hard-deleted (03:15 UTC). Rows still inside their retry budget are never touched by this cron                                                         |
| `OUTBOX_PARKED_RETENTION_DAYS` | `30`     | No       | Age after which a **parked** row (attempts exhausted, never delivered) is dropped by the 03:50 UTC cron, logging `eventType`/`lastError`. Validated at boot to be ≥ `OUTBOX_RETENTION_DAYS`  |
| `OUTBOX_PURGE_BATCH_SIZE`      | `1000`   | No       | Rows deleted per purge batch                                                                                                                                                                 |
| `OUTBOX_PURGE_MAX_BATCHES`     | `200`    | No       | Batches per purge run — the cap is `BATCH_SIZE × MAX_BATCHES` rows/night                                                                                                                     |

## Scheduler cleanup

| Variable                               | Default | Description                                                                                      |
| -------------------------------------- | ------- | ------------------------------------------------------------------------------------------------ |
| `AUDIT_LOG_RETENTION_MONTHS`           | `12`    | Monthly `audit_logs` partitions kept before the daily DROP (04:30 UTC)                           |
| `DLQ_ALERT_THRESHOLD`                  | `10`    | Alert threshold per dead-letter queue                                                            |
| `INACTIVE_USER_RETENTION_DAYS`         | `90`    | Days since the last status change before an inactive user is purged                              |
| `USER_PURGE_BATCH_SIZE`                | `500`   | Users deleted per cleanup batch                                                                  |
| `USER_PURGE_MAX_BATCHES`               | `200`   | Maximum user cleanup batches per run                                                             |
| `STORED_FILE_CLEANUP_BATCH_SIZE`       | `500`   | Stored-file records read per page by the cleanup jobs                                            |
| `STORED_FILE_FINALIZING_STALE_MINUTES` | `90`    | FINALIZING age considered abandoned. Minimum `90`, above the longest `UPLOAD_REQUEST_TIMEOUT_MS` |
| `STORED_FILE_VERIFYING_STALE_HOURS`    | `24`    | VERIFYING age that logs an error. The row is removed only if its object is missing               |
| `STORED_FILE_REJECTED_RETAIN_HOURS`    | `72`    | REJECTED row retained after its bytes are purged                                                 |
| `STORED_FILE_ORPHAN_GRACE_MINUTES`     | `60`    | Grace before an owner-deleted file is reclaimed                                                  |
| `STORED_FILE_PURGE_AFTER_DAYS`         | `30`    | Recovery window before a soft-deleted file dies                                                  |
| `STORED_FILE_PURGE_MAX_BATCHES`        | `200`   | Maximum pages per run of the retention purge and of each orphan sweep                            |
| `VERIFICATION_PURGE_GRACE_DAYS`        | `1`     | Age past `expiresAt` before a token is deleted                                                   |
| `VERIFICATION_PURGE_BATCH_SIZE`        | `1000`  | Verification rows deleted per batch                                                              |
| `VERIFICATION_PURGE_MAX_BATCHES`       | `200`   | Maximum verification purge batches per run                                                       |
| `SESSION_PURGE_GRACE_DAYS`             | `1`     | Age past `expiresAt` before a session is deleted                                                 |
| `SESSION_PURGE_BATCH_SIZE`             | `1000`  | Sessions deleted per batch                                                                       |
| `SESSION_PURGE_MAX_BATCHES`            | `200`   | Maximum session purge batches per run                                                            |
| `NOTIFICATION_PURGE_RETENTION_DAYS`    | `90`    | Age after which a read notification is deleted                                                   |
| `NOTIFICATION_PURGE_BATCH_SIZE`        | `1000`  | Notifications deleted per batch                                                                  |
| `NOTIFICATION_PURGE_MAX_BATCHES`       | `100`   | Maximum notification purge batches per run                                                       |
| `INVITATION_PURGE_RETENTION_DAYS`      | `30`    | Age past `expiresAt` before an invitation is deleted                                             |
| `INVITATION_PURGE_BATCH_SIZE`          | `500`   | Invitations deleted per batch                                                                    |
| `INVITATION_PURGE_MAX_BATCHES`         | `100`   | Maximum invitation purge batches per run                                                         |

## Bull Board

| Variable              | Default | Required             | Description                                                           |
| --------------------- | ------- | -------------------- | --------------------------------------------------------------------- |
| `BULL_BOARD_ENABLED`  | `true`  | No                   | Mount `/api/admin/queues`                                             |
| `BULL_BOARD_USER`     | `admin` | Yes (rotate in prod) | Basic-auth username                                                   |
| `BULL_BOARD_PASSWORD` | `admin` | Yes (rotate in prod) | Basic-auth password; the env validator rejects defaults in production |

Brute-force protection is not configurable: `/api/admin/queues` allows 10 **failed** Basic-auth
attempts per client network (the address for IPv4, the /64 for IPv6) per minute, counted in the
shared rate-limit Redis (db 4) so the ceiling holds across replicas. Authenticated traffic is never
counted — the dashboard polls its queue API every few seconds — but once a network has spent the
budget, every request from it answers `429` until the minute is over, valid credentials included:
a correct password that still got through would turn the budget into a no-op for a guesser. An
operator who shares an address with a guesser (NAT, VPN exit) is therefore locked out for up to a
minute. Every request reads that counter, so if that Redis is unreachable or does not answer the
surface fails closed with `503`, for valid credentials as well.

## Observability

| Variable                         | Default                                  | Required | Description                                                                                                                                                                                           |
| -------------------------------- | ---------------------------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `LOG_LEVEL`                      | `info`                                   | No       | pino log level: `trace`, `debug`, `info`, `warn`, `error`                                                                                                                                             |
| `LOG_PRETTY`                     | `true`                                   | No       | `true` or `false`; any other value stops the boot. Pretty-print development logs (host and dev Compose alike); `pino-pretty` ships as a runtime dependency in dev images specifically to support this |
| `COMPOSE_PROJECT_NAME`           | `nestjs-fastify-nx`                      | No       | Prefix for Compose containers, networks, volumes, and locally built image tags                                                                                                                        |
| `SWARM_STACK_NAME`               | `app`                                    | No       | The stack of `scripts/swarm-local-test.sh` is this value plus `-local-test`; independent from the Compose project name                                                                                |
| `PROD_STARTUP_TIMEOUT_SECONDS`   | `120`                                    | No       | Maximum time `build-prod.sh` waits for the production stack to become healthy                                                                                                                         |
| `ENABLE_METRICS`                 | `false`                                  | No       | Expose `/metrics` for Prometheus (excluded from `api/v1` prefix)                                                                                                                                      |
| `METRICS_ALLOW_CIDRS`            | —                                        | No       | Comma-separated IP addresses and CIDR ranges allowed to hit `/metrics` (empty = loopback only). An entry that is not valid, such as `10.0.0.0/08`, has no effect                                      |
| `OTEL_ENABLED`                   | `false`                                  | No       | Bootstrap the OpenTelemetry SDK                                                                                                                                                                       |
| `OTEL_SERVICE_NAME`              | `nestjs-fastify-api`                     | No       | Reported service name. The worker and the scheduler default to `nestjs-fastify-worker` and `nestjs-fastify-scheduler`                                                                                 |
| `OTEL_SERVICE_NAMESPACE`         | `app`                                    | No       | Reported service namespace                                                                                                                                                                            |
| `OTEL_SERVICE_VERSION`           | `0.0.0`                                  | No       | Release/version attached to OTel resources and Sentry events                                                                                                                                          |
| `OTEL_EXPORTER_OTLP_ENDPOINT`    | `http://localhost:4318`                  | No       | OTLP/HTTP collector endpoint                                                                                                                                                                          |
| `OTEL_EXPORTER_OTLP_HEADERS`     | —                                        | No       | Optional collector auth headers                                                                                                                                                                       |
| `OTEL_TRACES_SAMPLER_RATIO`      | `1`                                      | No       | Head sampling ratio for **new** traces. Keep `1` with Collector tail sampling; discarded head traces cannot be recovered                                                                              |
| `OTEL_TRUST_INBOUND_TRACEPARENT` | `false`                                  | No       | Trust client `traceparent`/`baggage`. Keep `false` on a public edge; `true` only behind a trusted mesh/gateway                                                                                        |
| `OTEL_METRICS_EXPORT_ENABLED`    | `false`                                  | No       | Push OTLP metrics from this process. Keep `false` for the API (`@prometheus-io/client` `/metrics` is source of truth); `true` for worker/scheduler which have no scrape endpoint                      |
| `OTEL_DEBUG`                     | `false`                                  | No       | Verbose SDK logging                                                                                                                                                                                   |
| `TRUST_INBOUND_REQUEST_ID`       | `false`                                  | No       | Accept sanitized `X-Request-Id` from a trusted gateway; keep false for public callers                                                                                                                 |
| `GRAFANA_ADMIN_PASSWORD`         | `admin`                                  | No       | Local Grafana admin password; must be replaced on shared/remote hosts                                                                                                                                 |
| `SENTRY_DSN`                     | —                                        | No       | Sentry DSN; leave empty to disable                                                                                                                                                                    |
| `SENTRY_TRACES_SAMPLE_RATE`      | `0.01` (api, scheduler) · `0.1` (worker) | No       | Sentry tracing sample rate. The api default is deliberately 1%: one transaction per request means 0.1 at 1k RPS bills ~8.6M traces/day                                                                |
| `SENTRY_ENVIRONMENT`             | `development`                            | No       | Reported Sentry environment tag                                                                                                                                                                       |
| `SENTRY_RELEASE`                 | `OTEL_SERVICE_VERSION`                   | No       | Release tag of each Sentry event                                                                                                                                                                      |

## CI / Nx cache

The workspace does not use Nx Cloud. CI keeps the local Nx cache in `.nx/` and restores it with `actions/cache`.

| Variable                      | Default (CI)         | Required | Description                                                                                               |
| ----------------------------- | -------------------- | -------- | --------------------------------------------------------------------------------------------------------- |
| `NX_NO_CLOUD`                 | `true`               | No       | Disables Nx Cloud for every `nx` call                                                                     |
| `NX_CACHE_DIRECTORY`          | `.nx/cache`          | No       | Local task cache that `actions/cache` restores                                                            |
| `NX_WORKSPACE_DATA_DIRECTORY` | `.nx/workspace-data` | No       | Project graph and the database of the task cache. Without it, Nx does not find the results in `.nx/cache` |
| `NX_DB_NAME`                  | `ci`                 | No       | Fixed name of that database. The default name depends on the machine, so a restored cache is not found    |

## Docker images

| Variable             | Default | Required | Description                                                                                       |
| -------------------- | ------- | -------- | ------------------------------------------------------------------------------------------------- |
| `APP_IMAGE`          | —       | Prod     | Immutable app image (api/worker/scheduler)                                                        |
| `MIGRATION_IMAGE`    | —       | Prod     | Immutable migration image reference                                                               |
| `API_PORT`           | `3000`  | No       | Host port mapped to the API container                                                             |
| `API_DEBUG_PORT`     | `9229`  | No       | Host port mapped to the Node inspector (dev)                                                      |
| `API_REPLICAS`       | `1`     | No       | API replicas in the production and Swarm overlays. Keep `1` without Swarm: the host port is fixed |
| `WORKER_REPLICAS`    | `1`     | No       | Worker replicas in the production and Swarm overlays                                              |
| `SCHEDULER_REPLICAS` | `1`     | No       | Leader-elected scheduler replicas                                                                 |
