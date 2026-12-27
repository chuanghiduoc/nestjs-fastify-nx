# Getting Started

## Prerequisites

- Docker Desktop: it is enough to run the stack
- Node.js 26+ and pnpm 12.31+ (`npm install --global pnpm@12.31.0`) to write code and run the tests

## Setup

```bash
# 1. Clone
git clone https://github.com/chuanghiduoc/nestjs-fastify-nx.git
cd nestjs-fastify-nx

# 2. Copy environment file
./scripts/gen-env.sh             # creates .env and generates a real BETTER_AUTH_SECRET

# 3. Start all services. For hot reload, use ./scripts/dev.sh api
./scripts/build-dev.sh
```

To start fewer containers, use `./scripts/build-dev.sh --lite`. One Redis does the work of two, and files go to a
Docker volume in place of Garage. The API is the same. Do not use this mode to test a Redis that evicts keys or an
S3 policy.

## Services

| Service       | URL                                                      | Credentials                                             |
| ------------- | -------------------------------------------------------- | ------------------------------------------------------- |
| API           | [http://localhost:3000](http://localhost:3000)           | —                                                       |
| API Docs      | [http://localhost:3000/docs](http://localhost:3000/docs) | Scalar (dev only)                                       |
| Garage S3 API | [http://localhost:9000](http://localhost:9000)           | `STORAGE_ACCESS_KEY` / `STORAGE_SECRET_KEY` from `.env` |
| PostgreSQL    | localhost:5432                                           | postgres / postgres                                     |
| Redis Cache   | localhost:6379                                           | —                                                       |
| Redis Queue   | localhost:6380                                           | —                                                       |

## Verify Installation

```bash
curl http://localhost:3000/api/v1/health
# Expected: {"status":"ok"}

curl http://localhost:3000/api/v1/health/live
# Expected: {"status":"ok","timestamp":"..."}
```

## Running Tests

```bash
# Install dependencies
pnpm install

# Unit tests
pnpm nx run-many --target=test --all

# Integration tests (Testcontainers — Docker required; bypass cache to exercise databases)
pnpm nx run-many --target=test --parallel=2 --skip-nx-cache -- integration

# E2E tests (Docker required)
pnpm nx run api:e2e
```

## Production env files

Local development uses one shared `.env`. Production uses one env file for each process:

| File             | Process             | Main credential scope                       |
| ---------------- | ------------------- | ------------------------------------------- |
| `.env.api`       | Fastify API         | session/auth, S3, CORS, API database role   |
| `.env.worker`    | BullMQ worker       | queues, mail, storage, worker database role |
| `.env.scheduler` | cron + outbox relay | queue/cache, scheduler database role        |
| `.env.migration` | Prisma migration    | migration/admin database role               |

Each process gets only the credentials it uses. Git ignores these files. Commit only
`.env.example`, never real values. `./scripts/gen-env.sh --prod` writes all four files. For the
reasons and the database roles, read [Security](security.md#infrastructure-credentials-are-split-per-runtime).
For the deploy procedure, read [Deployment](deployment.md).

## Endpoint map

`/api` is the global prefix and `/v1` is the default URI version. Errors use
`application/problem+json` and include `X-Request-Id`.

### REST

| Method | Endpoint                      | Auth              | Purpose                            |
| ------ | ----------------------------- | ----------------- | ---------------------------------- |
| `GET`  | `/`                           | public            | service name and version           |
| `GET`  | `/api/v1/health/live`         | public            | liveness probe                     |
| `GET`  | `/api/v1/health/ready`        | public            | readiness: PostgreSQL + Redis      |
| `GET`  | `/api/v1/health`              | public            | aggregate health check             |
| `GET`  | `/api/v1/health/dependencies` | metrics allowlist | BullMQ, PgBouncer, and replica lag |
| `GET`  | `/metrics`                    | metrics allowlist | Prometheus metrics                 |
| `GET`  | `/api/v1/users/me`            | session cookie    | current user profile               |
| `POST` | `/api/v1/upload/presign`      | session cookie    | issue a presigned POST policy      |
| `POST` | `/api/v1/upload/confirm`      | session cookie    | confirm an upload                  |

Tenant-facing endpoints, each gated by an organization permission rather than a platform role
(creating or publishing legal documents is the one back-office exception: it is gated by the
platform `ADMIN` role because a term binds every tenant):

| Method                  | Endpoint                                          | Permission                        |
| ----------------------- | ------------------------------------------------- | --------------------------------- |
| `GET`                   | `/api/v1/organizations/current`                   | `organization:read`               |
| `GET`/`POST`            | `/api/v1/organizations/current/roles`             | `role:read` / `role:create`       |
| `PATCH`/`DELETE`        | `/api/v1/organizations/current/roles/{role}`      | `role:update` / `role:delete`     |
| `GET`/`POST`            | `/api/v1/organizations/current/teams`             | `team:read` / `team:create`       |
| `PATCH`/`DELETE`        | `/api/v1/organizations/current/teams/{id}`        | `team:update` / `team:delete`     |
| `GET`                   | `/api/v1/organizations/current/invitations`       | `invitation:read`                 |
| `DELETE`                | `/api/v1/organizations/current/invitations/{id}`  | `invitation:cancel`               |
| `GET`                   | `/api/v1/audit-logs`                              | `audit_log:read`                  |
| `GET`/`POST`            | `/api/v1/api-keys`                                | `api_key:read` / `api_key:create` |
| `DELETE`                | `/api/v1/api-keys/{id}`                           | `api_key:revoke`                  |
| `GET`                   | `/api/v1/notifications`                           | `notification:read`               |
| `POST`                  | `/api/v1/notifications/{id}/read`, `/read-all`    | `notification:update`             |
| `GET`                   | `/api/v1/feature-flags`, `/evaluate`              | `feature_flag:read`               |
| `POST`/`PATCH`/`DELETE` | `/api/v1/feature-flags[/{id}]`                    | `feature_flag:manage`             |
| `GET`                   | `/api/v1/terms`, `/{type}/latest`, `/acceptances` | `term:read`                       |
| `POST`                  | `/api/v1/terms/{id}/accept`                       | `term:accept`                     |
| `POST`                  | `/api/v1/terms[/{id}/publish]`                    | platform `ADMIN` (`User.role`)    |
| `GET`/`DELETE`          | `/api/v1/sessions[/{id}]`                         | `session:read` / `session:revoke` |
| `POST`                  | `/api/v1/sessions/revoke-others`                  | `session:revoke`                  |

Two endpoints also accept an API key (`Authorization: Bearer sk_…` or `X-Api-Key`):
`GET /api/v1/feature-flags` and `GET /api/v1/feature-flags/evaluate`. A route accepts a key only
when it carries `@AllowApiKey()`.

Upload flows — pick one per use case:

```text
Direct (large files; bytes never pass through the api's request path on s3):
POST /api/v1/upload/presign { "contentType": "image/png" }
  -> browser POSTs multipart data to the returned url (S3/Garage, or the api with STORAGE_DRIVER=local)
  -> POST /api/v1/upload/confirm { "key": "uploads/<user>/<organization>/<file>.png" }
  -> READY + url in the same response

Through the api (small files; one request):
POST /api/v1/upload            multipart, field "file"   -> READY + url
POST /api/v1/upload/batch      multipart, fields "file"  -> list of READY files
```

With the opt-in malware scanner (`docker/compose.malware-scan.yml`) both flows return `VERIFYING`
instead; the worker checks magic bytes + ClamAV and the client polls `GET /api/v1/upload/:id` until
`READY`. A download URL is returned only after the file reaches `READY`.

### Authentication

Better Auth is mounted under `/api/auth/*` and uses cookie sessions. Common routes:

```text
POST /api/auth/sign-up/email
POST /api/auth/sign-in/email
POST /api/auth/sign-out
GET  /api/auth/get-session
POST /api/auth/request-password-reset
POST /api/auth/reset-password
```

For the complete list, use `/docs` or the generated OpenAPI document. Better Auth can add provider
routes and social-login routes.

### GraphQL

Endpoint: `POST /graphql`.

```graphql
query {
  me {
    id
    email
    name
    role
    status
  }
}
```

The `users(...)` query requires the `member:read` organization permission. Introspection is disabled in
production.

### WebSocket

Socket.IO uses the `/ws` path and authenticates with the session cookie or a
handshake token, as implemented by the current adapter. Browser clients should
send the cookie from the same origin; other clients should use `auth.token`.
The server accepts the WebSocket transport only, so set `transports: ['websocket']`
in every Socket.IO client. Long polling needs sticky sessions as soon as two API
replicas run.

## Where to find the code

| Concern                                     | Location                                       |
| ------------------------------------------- | ---------------------------------------------- |
| HTTP bootstrap, CORS, Helmet, rate limiting | `apps/api/src/bootstrap/configure-http-app.ts` |
| Authentication, sessions, and role guards   | `libs/infra/src/auth`                          |
| User use cases and repositories             | `libs/modules/src/users`                       |
| Upload presign and confirmation             | `libs/modules/src/upload`                      |
| Roles, teams, invitations                   | `libs/modules/src/organizations`               |
| Machine credentials                         | `libs/modules/src/api-keys`                    |
| In-app notifications                        | `libs/modules/src/notifications`               |
| Feature flags                               | `libs/modules/src/feature-flags`               |
| Legal terms and acceptance                  | `libs/modules/src/terms`                       |
| Session listing and revocation              | `libs/modules/src/sessions`                    |
| Audit trail                                 | `libs/modules/src/audit-log`                   |
| Permissions of each resource                | `libs/shared/src/lib/permission-catalog`       |
| Prisma contract and migrations              | `prisma/`                                      |
| Queue processing                            | `apps/worker`                                  |
| Cron jobs and outbox relay                  | `apps/scheduler`                               |
| Database, Redis, and S3 adapters            | `libs/infra/src`                               |
| DTOs, errors, and OpenAPI contracts         | `libs/contracts`                               |
| Generated REST client                       | `libs/api-client`                              |

If you change a DTO or a controller, run these commands:

```bash
pnpm codegen:full
pnpm typecheck:all
pnpm lint:all
pnpm nx run-many -t test --all
```

## Understand the codebase

New here? Read these in order:

1. [Architecture](architecture.md) — the big picture: monorepo layout, the layer
   diagram, module boundaries, auth flow, and the API contract.
2. [Domain Module Anatomy](domain-module-anatomy.md) — every file inside a module
   explained one-by-one (what it is, why it exists, when to create one, how to
   wire it), using the real `users` module.
3. [Creating a Module](creating-a-module.md) — scaffold a new bounded context with
   the generator once the above makes sense.

## When something breaks

See [Troubleshooting](troubleshooting.md) for common failure modes —
install errors on Windows, migration aborts, BullMQ retry exhaustion,
and image-pull issues in production.
