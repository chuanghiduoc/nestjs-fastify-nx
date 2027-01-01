# Environment Variables

`./scripts/gen-env.sh` creates `.env` from `.env.example`. A variable is optional unless its note starts with **Required** (always) or **Prod** (production only). `—` means unset. An empty value counts as unset.

## Database

| Variable                                          | Default                                                   | Notes                                                                                                                                          |
| ------------------------------------------------- | --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`                                    | `postgresql://postgres:postgres@localhost:5432/nestjs_db` | **Required.** In production, api and worker do not start if row-level security does not bind the role (owner, superuser or `BYPASSRLS`)        |
| `DATABASE_DIRECT_URL`                             | —                                                         | Bypasses the pooler for migrations and `VACUUM`. Also enables the PgBouncer health check                                                       |
| `DATABASE_REPLICA_URL`                            | —                                                         | Read replica for `PrismaService.dbRead`                                                                                                        |
| `DATABASE_REPLICA_POOL_MAX`                       | `10`                                                      | Max connections to the replica                                                                                                                 |
| `DATABASE_POOL_MAX`                               | `20`                                                      | Max pool connections per process                                                                                                               |
| `DATABASE_POOL_MIN`                               | `0`                                                       | Must not exceed `DATABASE_POOL_MAX`                                                                                                            |
| `DATABASE_IDLE_TIMEOUT_MS`                        | `10000`                                                   | Idle connection timeout                                                                                                                        |
| `DATABASE_CONNECTION_TIMEOUT_MS`                  | `5000`                                                    | Connection acquire timeout                                                                                                                     |
| `DATABASE_STATEMENT_TIMEOUT_MS`                   | `30000`                                                   | The client gives up 5 seconds later if the server does not answer                                                                              |
| `DATABASE_TX_TIMEOUT_MS`                          | `30000`                                                   | Interactive transaction limit. Keep it at or above the statement timeout and below the 40 s `idle_in_transaction_session_timeout` of the roles |
| `DATABASE_APPLICATION_NAME`                       | `nestjs-fastify-<app>`                                    | Shown in `pg_stat_activity`                                                                                                                    |
| `DB_PASSWORD_FILE`                                | —                                                         | Secret file injected into database URLs without a password                                                                                     |
| `DATABASE_SLOW_QUERY_MS`                          | `200`                                                     | Logs slower queries at `warn`, without params                                                                                                  |
| `DATABASE_LOG_QUERIES`                            | `false`                                                   | Logs every query **with params** at `debug`. Needs `LOG_LEVEL=debug`; ignored in production                                                    |
| `DB_REPLICATION_LAG_THRESHOLD_MS`                 | `30000`                                                   | Replica lag that fails the deep health check                                                                                                   |
| `POSTGRES_USER` / `POSTGRES_PASSWORD`             | `postgres` / `postgres`                                   | Compose only                                                                                                                                   |
| `POSTGRES_DB` / `POSTGRES_PORT`                   | `nestjs_db` / `5432`                                      | Compose only. The port is the host port                                                                                                        |
| `API_DB_USER` / `API_DB_PASSWORD`                 | `api_user` / `api_dev_password`                           | Compose only. Bound by row-level security                                                                                                      |
| `WORKER_DB_USER` / `WORKER_DB_PASSWORD`           | `worker_user` / `worker_dev_password`                     | Compose only. Bound by row-level security; `SELECT` and `UPDATE` on `stored_files` only                                                        |
| `SCHEDULER_DB_USER` / `SCHEDULER_DB_PASSWORD`     | `scheduler_user` / `scheduler_dev_password`               | Compose only. A policy lets it reach every organization, on the tables of its jobs only                                                        |
| `POSTGRES_ADMIN_USER` / `POSTGRES_ADMIN_PASSWORD` | —                                                         | **Prod.** Schema owner for the migration and `db-grants`. Dev uses `POSTGRES_USER`                                                             |
| `POSTGRES_ADMIN_HOST` / `POSTGRES_ADMIN_PORT`     | `postgres` / `5432`                                       | Server for `db-grants`. Set both for a managed PostgreSQL                                                                                      |

## Redis

| Variable                            | Default              | Notes                                                                                        |
| ----------------------------------- | -------------------- | -------------------------------------------------------------------------------------------- |
| `REDIS_CACHE_HOST`                  | `localhost`          | **Required.**                                                                                |
| `REDIS_CACHE_PORT`                  | `6379`               | **Required.**                                                                                |
| `REDIS_CACHE_PASSWORD`              | `cache_dev_password` | **Prod.** Only the api receives it. Blank starts the local instance without a password       |
| `REDIS_QUEUE_HOST`                  | `localhost`          | **Required.**                                                                                |
| `REDIS_QUEUE_PORT`                  | `6380`               | **Required.**                                                                                |
| `REDIS_QUEUE_PASSWORD`              | `queue_dev_password` | **Prod.** For api, worker and scheduler                                                      |
| `REDIS_QUEUE_PREFIX`                | `bull`               | BullMQ key prefix                                                                            |
| `REDIS_PUBSUB_DB`                   | `2`                  | DB of the WebSocket leases. Pub/sub ignores the index, so give each deployment its own Redis |
| `WS_CONNECTION_LIMIT_PER_IP`        | `50`                 | Active WebSocket connections per client IP                                                   |
| `WS_SESSION_REVALIDATE_MS`          | `60000`              | Interval of the session check and lease renewal. Max 5 minutes                               |
| `WS_SESSION_REVALIDATE_CONCURRENCY` | `20`                 | Parallel session checks per api process                                                      |
| `WS_MESSAGE_RATE_LIMIT_MAX`         | `60`                 | Messages per socket per window                                                               |
| `WS_MESSAGE_RATE_LIMIT_WINDOW_MS`   | `10000`              | Length of that window                                                                        |

Queue producers have a two-second connection, socket and command timeout. While Redis is offline they fail the caller and buffer nothing. Leader election runs when the client connects and then every ten seconds.

## Storage (S3-compatible)

| Variable                                   | Default                      | Notes                                                                                                                                                     |
| ------------------------------------------ | ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `STORAGE_DRIVER`                           | `s3`                         | `s3`, or `local`: a volume shared by api, worker and scheduler on a single host                                                                           |
| `STORAGE_LOCAL_ROOT`                       | `storage`                    | Directory of the `local` driver. `/var/lib/app/storage` in containers                                                                                     |
| `STORAGE_LOCAL_SIGNING_SECRET`             | —                            | **Prod** with `local`. HMAC key (≥ 32 chars) for presigned URLs. Give it to the api only                                                                  |
| `STORAGE_ENDPOINT`                         | `http://localhost:9000`      | **Required** with `s3`. Address that the apps use                                                                                                         |
| `STORAGE_PUBLIC_ENDPOINT`                  | —                            | **Prod** (api) with `local`: the public api origin. With `s3`: the browser-facing endpoint, when the browser cannot resolve `STORAGE_ENDPOINT`            |
| `STORAGE_ACCESS_KEY`                       | `GK000000000000000000000000` | **Required** with `s3`; production refuses the default. Garage needs `GK` + 24 hex chars and never re-imports an id: to rotate the secret, issue a new id |
| `STORAGE_SECRET_KEY`                       | `000…0001`                   | **Required** with `s3`; production refuses the default. Garage needs 64 hex chars                                                                         |
| `STORAGE_BUCKET`                           | `uploads`                    | **Required.**                                                                                                                                             |
| `STORAGE_REGION`                           | `us-east-1`                  | Must match the backend, or signing fails with `AuthorizationHeaderMalformed`. Garage sets it in `docker/garage/garage.toml`                               |
| `STORAGE_ORPHAN_EXPIRY_DAYS`               | `1`                          | Age at which an unconfirmed object under `uploads/` is deleted                                                                                            |
| `STORAGE_FORCE_PATH_STYLE`                 | `true`                       | Set `false` for AWS S3                                                                                                                                    |
| `STORAGE_CHECKSUM_MODE`                    | `WHEN_SUPPORTED`             | Set `WHEN_REQUIRED` if the backend rejects `x-amz-checksum-crc32` (older Ceph RGW, Backblaze B2)                                                          |
| `UPLOAD_PRESIGN_EXPIRES_SECONDS`           | `300`                        | Upload policy lifetime (60–3600)                                                                                                                          |
| `STORAGE_DOWNLOAD_URL_EXPIRES_SECONDS`     | `3600`                       | Download URL lifetime (60–86400)                                                                                                                          |
| `GARAGE_PORT`                              | `9000`                       | Compose only. Host port of Garage                                                                                                                         |
| `GARAGE_RPC_SECRET` / `GARAGE_ADMIN_TOKEN` | dev values                   | Compose only. Secrets of the Garage containers; the apps never receive them                                                                               |
| `MALWARE_SCANNER_ENABLED`                  | `false`                      | Scan each upload before it becomes `READY`. Set the same value for api and worker                                                                         |
| `MALWARE_SCANNER_HOST`                     | `localhost`                  | ClamAV host                                                                                                                                               |
| `MALWARE_SCANNER_PORT`                     | `3310`                       | ClamAV port                                                                                                                                               |
| `MALWARE_SCANNER_TIMEOUT_MS`               | `30000`                      | Idle time before the job fails and is retried. Keep clamd's `MaxScanTime` a few seconds below it                                                          |
| `MALWARE_SCANNER_MAX_BYTES`                | `2147483648`                 | Objects of this size or larger are published without a scan. 2 GiB is the limit of ClamAV                                                                 |

**Upload flow.** `POST /api/v1/upload/presign` returns a policy, the browser uploads to storage, and `POST /api/v1/upload/confirm` checks the size and the magic bytes. Allowed types: `image/jpeg`, `image/png`, `image/gif`, `image/webp`, `application/pdf`.

- Without the scanner, confirm returns `READY` and a download URL.
- With the scanner, the file goes `FINALIZING` → `VERIFYING` → `READY` or `REJECTED`. If the queue refuses the job, the scheduler adds it again within a minute.
- `POST /api/v1/upload` and `/upload/batch` return no download URL, because an idempotent replay outlives the signed URL. Read it from `GET /api/v1/upload/{id}`.
- With `STORAGE_DRIVER=local` the calls are the same. The URLs point at `POST /api/v1/storage/local/uploads` (form fields first, `file` last) and `GET /api/v1/storage/local/objects`. Both are public and use an expiring HMAC signature.

**`READY` does not mean scanned.** Read `scanOutcome`: `CLEAN`, or `SKIPPED_TOO_LARGE` for a file published without a scan.

**Scanner limits.**

- Keep `MALWARE_SCANNER_MAX_BYTES` at or below clamd's `MaxFileSize`, `MaxScanSize` and `StreamMaxLength`. Above the first two, a clean file is rejected. Above the last, it is published as `SKIPPED_TOO_LARGE`.
- An archive that exceeds a scan limit (`Heuristics.Limits.Exceeded.*`) is rejected and deleted.
- A `MaxScanTime` reply fails the job. On the last attempt the file is rejected and deleted.
- A scanner outage, including silence past `MALWARE_SCANNER_TIMEOUT_MS`, never rejects a file. The scheduler keeps adding the job again.

**Which backend to run.** The stack bundles Garage. Another backend must support the three operations below. "Enforced" means that a stale ETag was refused in a test against a live container.

| Backend                    | `PostObject` policy | `CopyObject` with `x-amz-copy-source-if-match` | `GetObject` with `Range` | CRC32 | Licence                    |
| -------------------------- | ------------------- | ---------------------------------------------- | ------------------------ | ----- | -------------------------- |
| AWS S3                     | yes                 | yes                                            | yes                      | yes   | commercial                 |
| SeaweedFS                  | yes                 | enforced                                       | yes                      | yes   | Apache-2.0                 |
| Garage 2.x                 | yes                 | enforced                                       | yes                      | yes   | AGPL-3.0                   |
| MinIO `RELEASE.2025-09-07` | yes                 | enforced                                       | yes                      | yes   | AGPL-3.0, images withdrawn |
| Cloudflare R2              | **no**              | **no**                                         | yes                      | n/a   | commercial                 |

[Cloudflare R2](https://developers.cloudflare.com/r2/api/s3/api/) needs a code change: a presigned `PUT` and a replacement for the ETag guard. SeaweedFS needs its own bucket and orphan-expiry setup in place of `garage-init`. Garage and SeaweedFS refuse a `tagging` field in a POST policy, so the expiry rule filters on the `uploads/` prefix.

## Authentication (Better Auth)

Read [Authentication flow](authentication-flow.md) for the design.

| Variable                           | Default | Notes                                                                                                                                                                                                                                                                                                                                                             |
| ---------------------------------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `BETTER_AUTH_SECRET`               | —       | **Prod.** Min 32 chars. Signs cookies and sessions                                                                                                                                                                                                                                                                                                                |
| `BETTER_AUTH_URL`                  | —       | **Prod.** Public api origin, for the cookie scope and the trusted origins                                                                                                                                                                                                                                                                                         |
| `FRONTEND_BASE_URL`                | —       | **Prod.** SPA origin with the pages of the [email flows](architecture.md#tokenized-email-flows-password-reset-email-verify-account-delete): `/reset`, `/verify-email`, `/delete-account` and `/delete-organization`. Also `/accept-invitation`, which [contributor-gotchas.md](contributor-gotchas.md#better-auth) describes. Dev falls back to `BETTER_AUTH_URL` |
| `ORGANIZATION_DELETION_GRACE_DAYS` | `7`     | Days between the schedule of an organization deletion and the deletion (1–90). The api reads it for a confirmed deletion, the scheduler for an organization without members: set the same value in `.env.api` and `.env.scheduler`. A change does not move a date that is already set                                                                             |
| `CORS_ORIGINS`                     | —       | **Prod.** Comma-separated origins for CORS, Socket.IO and cross-site requests that change state                                                                                                                                                                                                                                                                   |

### Social login (OAuth)

A provider is active only when both of its variables are set. Register the callback `${BETTER_AUTH_URL}/api/auth/callback/<provider>`. The frontend calls `signIn.social({ provider, callbackURL })`. Accounts link only on a verified email; do not add a provider to `accountLinking.trustedProviders`, because that skips the check.

| Variable                                        | Default |
| ----------------------------------------------- | ------- |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`     | —       |
| `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET`     | —       |
| `FACEBOOK_CLIENT_ID` / `FACEBOOK_CLIENT_SECRET` | —       |

## Application

| Variable                   | Default                               | Notes                                                                                                                                                                   |
| -------------------------- | ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NODE_ENV`                 | `development`                         | `development`, `production` or `test`                                                                                                                                   |
| `APP_NAME` / `APP_VERSION` | `nestjs-fastify-nx` / package version | Shown at `GET /`                                                                                                                                                        |
| `HOST` / `PORT`            | `0.0.0.0` / `3000`                    | Listen address of the api. A container needs `0.0.0.0`                                                                                                                  |
| `API_BASE_URL`             | `http://localhost:3000`               | Target of the generated client in SSR/Node. Origin only: a path is sent twice                                                                                           |
| `TRUST_PROXY_CIDRS`        | —                                     | **Prod.** IPs, CIDRs or presets whose `X-Forwarded-For` is trusted, or `none` if no proxy is in front of the api. List only addresses that a client cannot connect from |
| `TZ`                       | `UTC`                                 | IANA timezone of the containers. The runtime database roles stay on UTC                                                                                                 |
| `THROTTLER_ENABLED`        | `true`                                | Global rate limiter                                                                                                                                                     |
| `THROTTLER_LIMIT`          | `100`                                 | Requests per window. WebSocket handshakes have their own counter with this limit, or `WS_CONNECTION_LIMIT_PER_IP` if larger                                             |
| `THROTTLER_TTL`            | `60`                                  | Window in seconds                                                                                                                                                       |
| `THROTTLER_FAIL_OPEN`      | `true`                                | Allow traffic when the throttler Redis is down                                                                                                                          |

## Rate Limiting & Request Body Limits

Each `/api/auth/*` route has a limit. The client network is the IPv4 address or the IPv6 /64.

- **STRICT** (`AUTH_IP_RATE_LIMIT_MAX`), per network: `sign-in/email`, `sign-up/email`, `request-password-reset`, `reset-password`, `send-verification-email`, `change-password`, `change-email`, `verify-password`, `delete-user` and `two-factor/*`.
- **LOOSE** (`AUTH_SESSION_RATE_LIMIT_MAX`): all other routes. Users behind one address do not share this limit:
  - A request with a signed session token (`Authorization: Bearer`, or else the session cookie) counts for that session, on every address.
  - A request without a token counts for its network. `get-session` without a token has only the ceiling below.
  - `organization/invite-member`, `sign-in/social`, `callback/:id`, `reset-password/:token` and `verify-email` always count for the network, one counter for each route. They send mail, or start or finish a flow without a session, so a client with many sessions must not get more of them.
- **Ceiling** (`AUTH_SESSION_NETWORK_RATE_LIMIT_MAX`): the total of all LOOSE routes for one network. A request that the session or network limit refuses does not count, so one looping client cannot use it up.

The limiter checks the signature of the token, as Better Auth does, but not the database. A token that Better Auth did not sign is ignored: an unknown bearer token leaves the decision to the cookie, and a request without a valid cookie has no token. The signature stays valid after sign-out, so a client that signs in many times holds many tokens. The ceiling limits it.

The default ceiling holds ten sessions at their full limit; raise it if a large office shares one address.

The `x-ratelimit-*` headers describe the session or network limit. They describe the ceiling when the ceiling refuses the request, or when it is the only limit, and the account bucket when that bucket refuses the request.

Routes that name an address also have an **account bucket** (`AUTH_RATE_LIMIT_MAX`) per route and normalized address: `sign-in/email`, `sign-up/email`, `request-password-reset`, `send-verification-email`, `organization/invite-member` and `change-email` (`newEmail`). It counts every request, whatever the answer; only a successful sign-in clears its own bucket. An exhausted bucket answers `429`.

A stranger can exhaust the sign-in bucket of any address. A browser that signed in, signed up or reset the password holds a signed `known_device` cookie and gets its own bucket, so an owner on a new device can reset the password to get in.

A change of `BETTER_AUTH_SECRET` makes every device unknown and makes the two-factor secrets unreadable. Read [Two-factor sign-in](./authentication-flow.md#two-factor-sign-in) first.

| Variable                                  | Default       | Notes                                                                                                                                     |
| ----------------------------------------- | ------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `AUTH_RATE_LIMIT_MAX`                     | `5`           | Account bucket, per route and address                                                                                                     |
| `AUTH_IP_RATE_LIMIT_MAX`                  | `50`          | STRICT limit, per route and network                                                                                                       |
| `AUTH_RATE_LIMIT_WINDOW_MS`               | `900000`      | Window of both limits above                                                                                                               |
| `AUTH_SESSION_RATE_LIMIT_MAX`             | `60`          | LOOSE limit, per session, or per network without a session                                                                                |
| `AUTH_SESSION_NETWORK_RATE_LIMIT_MAX`     | `600`         | Ceiling of all LOOSE routes, per network. Unset: 600, or the LOOSE limit if that is higher. A value below the LOOSE limit stops the start |
| `AUTH_SESSION_RATE_LIMIT_WINDOW_MS`       | `60000`       | Window of the LOOSE limit and the ceiling                                                                                                 |
| `AUTH_RATE_LIMIT_FAIL_OPEN`               | `false`       | Allow requests when the Redis of the account bucket is down. The default answers `503`                                                    |
| `HTTP_BODY_LIMIT_BYTES`                   | `1048576`     | JSON body size                                                                                                                            |
| `UPLOAD_MAX_FILE_BYTES`                   | `10485760`    | File size, for multipart and presigned uploads                                                                                            |
| `UPLOAD_MAX_FILES`                        | `10`          | Files per multipart request                                                                                                               |
| `UPLOAD_MAX_TOTAL_BYTES`                  | `1073741824`  | Total size of one multipart request                                                                                                       |
| `UPLOAD_MAX_ORGANIZATION_BYTES`           | `10737418240` | Total size per organization. A deleted file counts until the purge                                                                        |
| `UPLOAD_MAX_CONCURRENT_REQUESTS`          | `4`           | Parallel multipart requests per api process                                                                                               |
| `UPLOAD_MAX_CONCURRENT_REQUESTS_PER_USER` | `2`           | The same, for one user                                                                                                                    |
| `UPLOAD_REQUEST_TIMEOUT_MS`               | `900000`      | Duration of one multipart request                                                                                                         |
| `UPLOAD_SPOOL_DIR`                        | —             | Absolute path for multipart spool files. Unset uses the OS temp directory                                                                 |
| `UPLOAD_STALL_WINDOW_MS`                  | `30000`       | Aborts an upload that sends less than 64 KiB in one window (1000–900000)                                                                  |
| `HTTP_MAX_EVENT_LOOP_DELAY_MS`            | `1000`        | Event-loop delay above which the api answers `503`                                                                                        |

A JSON or form body holds at most 1,000 fields, nested ones included; more answers `413`. The `content` of a legal document holds at most 1,000,000 UTF-8 bytes after JSON escaping.

**Upload spool.** The api writes each multipart file to disk until the response ends. Size the directory for `UPLOAD_MAX_FILE_BYTES` × `UPLOAD_MAX_FILES` × `UPLOAD_MAX_CONCURRENT_REQUESTS`: 400 MiB per replica with the defaults. It must exist and be writable. A full disk answers `503` with `Retry-After`. Files that a crash left behind are removed on the next upload, after twice `UPLOAD_REQUEST_TIMEOUT_MS`, and only when `UPLOAD_SPOOL_DIR` is set.

## Resilience & Idempotency

| Variable                       | Default | Notes                                                                                            |
| ------------------------------ | ------- | ------------------------------------------------------------------------------------------------ |
| `HTTP_REQUEST_TIMEOUT_MS`      | `30000` | Handler limit; answers `504`. The work itself still finishes. `0` disables it                    |
| `IDEMPOTENCY_ENABLED`          | `true`  | `Idempotency-Key` replay                                                                         |
| `IDEMPOTENCY_TTL_SECONDS`      | `86400` | How long a response stays replayable                                                             |
| `IDEMPOTENCY_LOCK_TTL_SECONDS` | `60`    | Lifetime of the in-flight lock. Must exceed `HTTP_REQUEST_TIMEOUT_MS`, or the api does not start |

- The server drops a request that has not fully arrived after `UPLOAD_REQUEST_TIMEOUT_MS` + 30 seconds.
- Redis commands on the request path wait at most one second. After that, each feature applies its outage policy: the throttler and the auth limit follow their `FAIL_OPEN` variable, idempotency fails open, Bull Board fails closed.

A mutating `/api/v1/*` request with an `Idempotency-Key` header replays its first 2xx response, with `Idempotent-Replayed: true`:

| Case                                             | Result                                                                |
| ------------------------------------------------ | --------------------------------------------------------------------- |
| Same key, different body                         | `422` `idempotency_key_mismatch`                                      |
| First request still running                      | `409` `idempotency_key_conflict`                                      |
| Retry of `POST /api/v1/api-keys` after a success | `409` `idempotency_key_consumed`, because the response holds a secret |
| 4xx response                                     | The key is released                                                   |
| 5xx response                                     | The key stays locked for the lock TTL: the write can be committed     |
| Multipart upload                                 | The lock lasts `UPLOAD_REQUEST_TIMEOUT_MS` + 30 seconds               |

Do not use this layer for payments or webhooks: read [HTTP Idempotency](./code-standards.md#http-idempotency--request-timeout).

## Error documentation

| Variable              | Default   | Notes                                                                                                    |
| --------------------- | --------- | -------------------------------------------------------------------------------------------------------- |
| `ERROR_DOCS_BASE_URL` | `/errors` | Base of the `type` field in error responses. Set an absolute URL only if you publish the pages elsewhere |

## Mail (SMTP)

Only the worker reads these variables.

| Variable                      | Default               | Notes                                                                          |
| ----------------------------- | --------------------- | ------------------------------------------------------------------------------ |
| `MAIL_HOST`                   | `localhost`           | **Required.** Production refuses the default                                   |
| `MAIL_PORT`                   | `1025`                | **Required.**                                                                  |
| `MAIL_USER` / `MAIL_PASSWORD` | —                     | SMTP credentials                                                               |
| `MAIL_IGNORE_TLS`             | `true`                | Skip STARTTLS. Must be `false` in production when `MAIL_USER` is set           |
| `MAIL_SECURE`                 | `false`               | TLS on connect (port 465)                                                      |
| `MAIL_REQUIRE_TLS`            | `false`               | Force STARTTLS. Production needs this or `MAIL_SECURE` when `MAIL_USER` is set |
| `MAIL_DEFAULT_EMAIL`          | `noreply@example.com` | **Required.** Production refuses the default                                   |
| `MAIL_DEFAULT_NAME`           | `No Reply`            | Sender name                                                                    |
| `MAILPIT_UI_PORT`             | `8025`                | Dev Compose only. Host port of the Mailpit inbox                               |

An SMTP session has 10 seconds to connect and start TLS; then the attempt fails and the queue retries it. The worker starts even when SMTP is down, and logs `SMTP transport verification failed`.

## Seeding

| Variable                   | Default              | Notes                                                                                                                            |
| -------------------------- | -------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `RUN_SEED`                 | `false`              | `true` runs `prisma/seed.mjs` after the migration                                                                                |
| `SEED_ADMIN_EMAIL`         | —                    | **Required** when seeding                                                                                                        |
| `SEED_ADMIN_PASSWORD`      | —                    | **Required** when seeding, unless `SEED_ADMIN_PASSWORD_FILE` is set                                                              |
| `SEED_ADMIN_PASSWORD_FILE` | —                    | Secret file. It has priority over `SEED_ADMIN_PASSWORD`                                                                          |
| `MIGRATION_MAX_ATTEMPTS`   | `10`                 | Attempts of `prisma db migrate`                                                                                                  |
| `MIGRATION_RETRY_DELAY_MS` | `1500`               | Delay between attempts                                                                                                           |
| `PGOPTIONS`                | `-c lock_timeout=5s` | Session options of the migration. A longer lock wait stops it, and it starts again. Set it empty for `CREATE INDEX CONCURRENTLY` |

## Eventing & Outbox

| Variable                       | Default  | Notes                                                                                                      |
| ------------------------------ | -------- | ---------------------------------------------------------------------------------------------------------- |
| `OUTBOX_TX_TIMEOUT_MS`         | `30000`  | Relay transaction limit. Keep it below the 40 s limit of the database roles                                |
| `OUTBOX_POLL_INTERVAL_MS`      | `1000`   | Polling interval                                                                                           |
| `OUTBOX_BATCH_SIZE`            | `50`     | Events per batch. A full batch starts the next one in the same poll                                        |
| `OUTBOX_MAX_BATCHES_PER_TICK`  | `20`     | Batches per poll                                                                                           |
| `OUTBOX_DISPATCH_CONCURRENCY`  | `8`      | Parallel deliveries, for different aggregates                                                              |
| `OUTBOX_DISPATCH_TIMEOUT_MS`   | `30000`  | A longer delivery counts as a failed attempt                                                               |
| `OUTBOX_MAX_ATTEMPTS`          | `10`     | Attempts before an event is parked. Give api and scheduler the same value, or the outbox metrics are wrong |
| `OUTBOX_RETRY_BASE_MS`         | `2000`   | The wait after attempt N is `min(BASE × 2^(N-1), MAX)`. Must not exceed `OUTBOX_RETRY_MAX_MS`              |
| `OUTBOX_RETRY_MAX_MS`          | `300000` | Backoff cap. With the defaults, attempts 1 and 10 are about 13.5 minutes apart                             |
| `OUTBOX_RETENTION_DAYS`        | `7`      | Age at which a processed row is deleted (03:15 UTC)                                                        |
| `OUTBOX_PARKED_RETENTION_DAYS` | `30`     | Age at which a parked row is deleted and logged (03:50 UTC). Must be ≥ `OUTBOX_RETENTION_DAYS`             |
| `OUTBOX_PURGE_BATCH_SIZE`      | `1000`   | Rows per purge batch                                                                                       |
| `OUTBOX_PURGE_MAX_BATCHES`     | `200`    | Batches per purge run                                                                                      |

## Worker queues

| Variable                           | Default | Notes                                                    |
| ---------------------------------- | ------- | -------------------------------------------------------- |
| `WORKER_EMAIL_CONCURRENCY`         | `5`     | Parallel email jobs per worker replica                   |
| `WORKER_UPLOAD_CONCURRENCY`        | `5`     | Parallel upload-verification jobs per worker replica     |
| `WORKER_EMAIL_LIMITER_MAX`         | `100`   | Email jobs per limiter window, for all replicas together |
| `WORKER_EMAIL_LIMITER_DURATION_MS` | `60000` | Limiter window                                           |

## Scheduler cleanup

A run deletes at most `*_BATCH_SIZE` × `*_MAX_BATCHES` rows.

| Variable                               | Default | Notes                                                                                                              |
| -------------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------ |
| `AUDIT_LOG_RETENTION_MONTHS`           | `12`    | Monthly `audit_logs` partitions to keep (dropped at 04:30 UTC)                                                     |
| `DLQ_ALERT_THRESHOLD`                  | `10`    | Jobs per dead-letter queue before an alert                                                                         |
| `INACTIVE_USER_RETENTION_DAYS`         | `90`    | Days since the last status change of an inactive user                                                              |
| `USER_PURGE_BATCH_SIZE`                | `500`   |                                                                                                                    |
| `USER_PURGE_MAX_BATCHES`               | `200`   |                                                                                                                    |
| `STORED_FILE_CLEANUP_BATCH_SIZE`       | `500`   | Page size of all file cleanup jobs                                                                                 |
| `STORED_FILE_FINALIZING_STALE_MINUTES` | `90`    | Age of an abandoned `FINALIZING` row. Minimum `90`                                                                 |
| `STORED_FILE_VERIFYING_STALE_HOURS`    | `24`    | `VERIFYING` age that logs an error. The row goes only if its object is missing                                     |
| `STORED_FILE_REJECTED_RETAIN_HOURS`    | `72`    | How long a `REJECTED` row stays                                                                                    |
| `STORED_FILE_ORPHAN_GRACE_MINUTES`     | `60`    | Grace before a file of a deleted organization is removed                                                           |
| `STORED_FILE_PURGE_AFTER_DAYS`         | `30`    | Recovery window of a soft-deleted file                                                                             |
| `STORED_FILE_PURGE_MAX_BATCHES`        | `200`   | Pages per run of the purge and of the orphan sweep                                                                 |
| `VERIFICATION_PURGE_GRACE_DAYS`        | `1`     | Days after `expiresAt`                                                                                             |
| `VERIFICATION_PURGE_BATCH_SIZE`        | `1000`  |                                                                                                                    |
| `VERIFICATION_PURGE_MAX_BATCHES`       | `200`   |                                                                                                                    |
| `SESSION_PURGE_GRACE_DAYS`             | `1`     | Days after `expiresAt`                                                                                             |
| `SESSION_PURGE_BATCH_SIZE`             | `1000`  |                                                                                                                    |
| `SESSION_PURGE_MAX_BATCHES`            | `200`   |                                                                                                                    |
| `NOTIFICATION_PURGE_RETENTION_DAYS`    | `90`    | Age of a read notification                                                                                         |
| `NOTIFICATION_PURGE_BATCH_SIZE`        | `1000`  |                                                                                                                    |
| `NOTIFICATION_PURGE_MAX_BATCHES`       | `100`   |                                                                                                                    |
| `INVITATION_PURGE_RETENTION_DAYS`      | `30`    | Days after `expiresAt`                                                                                             |
| `INVITATION_PURGE_BATCH_SIZE`          | `500`   |                                                                                                                    |
| `INVITATION_PURGE_MAX_BATCHES`         | `100`   |                                                                                                                    |
| `ORGANIZATION_PURGE_BATCH_SIZE`        | `100`   | For the job that schedules the deletion of organizations without members, and for the job that deletes on the date |
| `ORGANIZATION_PURGE_MAX_BATCHES`       | `100`   | The same two jobs                                                                                                  |

## Bull Board

| Variable              | Default | Notes                                    |
| --------------------- | ------- | ---------------------------------------- |
| `BULL_BOARD_ENABLED`  | `true`  | Mounts `/api/admin/queues`               |
| `BULL_BOARD_USER`     | `admin` | Basic-auth user                          |
| `BULL_BOARD_PASSWORD` | `admin` | **Prod.** Production refuses the default |

A client network gets 10 failed logins per minute across all replicas. After that, every request from it answers `429` until the minute ends, valid credentials included. If the rate-limit Redis is down, every request answers `503`.

## Observability

| Variable                         | Default                                 | Notes                                                                                          |
| -------------------------------- | --------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `LOG_LEVEL`                      | `info`                                  | `trace`, `debug`, `info`, `warn` or `error`                                                    |
| `LOG_PRETTY`                     | `true`                                  | `true` or `false`; another value stops the boot. Development only                              |
| `ENABLE_METRICS`                 | `false`                                 | Exposes `/metrics`                                                                             |
| `METRICS_ALLOW_CIDRS`            | —                                       | Addresses that can read `/metrics`. Empty allows loopback only. An invalid entry has no effect |
| `OTEL_ENABLED`                   | `false`                                 | Starts the OpenTelemetry SDK                                                                   |
| `OTEL_SERVICE_NAME`              | `nestjs-fastify-<app>`                  | Service name                                                                                   |
| `OTEL_SERVICE_NAMESPACE`         | `app`                                   | Service namespace                                                                              |
| `OTEL_SERVICE_VERSION`           | `0.0.0`                                 | Version on OTel resources and Sentry events                                                    |
| `OTEL_EXPORTER_OTLP_ENDPOINT`    | `http://localhost:4318`                 | OTLP/HTTP collector                                                                            |
| `OTEL_EXPORTER_OTLP_HEADERS`     | —                                       | Collector auth headers                                                                         |
| `OTEL_TRACES_SAMPLER_RATIO`      | `1`                                     | Share of new traces. Keep `1` with the tail sampler of the collector                           |
| `OTEL_TRUST_INBOUND_TRACEPARENT` | `false`                                 | Trust client trace headers. `true` only behind a trusted gateway                               |
| `OTEL_METRICS_EXPORT_ENABLED`    | `false`                                 | Push OTLP metrics. `false` for the api, which has `/metrics`; `true` for worker and scheduler  |
| `OTEL_DEBUG`                     | `false`                                 | SDK logs                                                                                       |
| `TRUST_INBOUND_REQUEST_ID`       | `false`                                 | Accept `X-Request-Id`. `true` only behind a trusted gateway                                    |
| `GRAFANA_ADMIN_PASSWORD`         | `admin`                                 | Replace it on a shared host                                                                    |
| `SENTRY_DSN`                     | —                                       | Empty disables Sentry                                                                          |
| `SENTRY_TRACES_SAMPLE_RATE`      | `0.01` (api, scheduler), `0.1` (worker) | A high rate on the api is expensive: one transaction per request                               |
| `SENTRY_ENVIRONMENT`             | `development`                           | Environment tag                                                                                |
| `SENTRY_RELEASE`                 | `OTEL_SERVICE_VERSION`                  | Release tag                                                                                    |

## CI / Nx cache

CI does not use Nx Cloud. `actions/cache` restores `.nx/`.

| Variable                      | Value in CI          | Notes                                                                       |
| ----------------------------- | -------------------- | --------------------------------------------------------------------------- |
| `NX_NO_CLOUD`                 | `true`               | Disables Nx Cloud                                                           |
| `NX_CACHE_DIRECTORY`          | `.nx/cache`          | Task cache                                                                  |
| `NX_WORKSPACE_DATA_DIRECTORY` | `.nx/workspace-data` | Database of the task cache. Without it, Nx does not find the cached results |
| `NX_DB_NAME`                  | `ci`                 | Fixed name. The default depends on the machine, so a restored cache is lost |

## Docker images

| Variable                       | Default              | Notes                                                        |
| ------------------------------ | -------------------- | ------------------------------------------------------------ |
| `APP_IMAGE`                    | —                    | **Prod.** Digest of the image for api, worker and scheduler  |
| `MIGRATION_IMAGE`              | —                    | **Prod.** Digest of the migration image                      |
| `API_BIND_HOST` / `API_PORT`   | `127.0.0.1` / `3000` | Host address and port of the api                             |
| `API_DEBUG_PORT`               | `9229`               | Dev only. Host port of the Node inspector                    |
| `NODE_DEBUG_OPTIONS`           | —                    | Dev only. `--inspect=0.0.0.0:9229` starts the inspector      |
| `API_REPLICAS`                 | `1`; Swarm `2`       | Keep `1` without Swarm: the host port is fixed               |
| `WORKER_REPLICAS`              | `1`; Swarm `2`       | Worker replicas                                              |
| `SCHEDULER_REPLICAS`           | `1`                  | Leader-elected: more replicas give failover only             |
| `COMPOSE_PROJECT_NAME`         | `nestjs-fastify-nx`  | Prefix of containers, networks, volumes and local image tags |
| `SWARM_STACK_NAME`             | `app`                | `scripts/swarm-local-test.sh` adds `-local-test`             |
| `PROD_STARTUP_TIMEOUT_SECONDS` | `120`                | How long `build-prod.sh --boot` waits for a healthy stack    |
