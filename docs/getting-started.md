# Getting Started

## Prerequisites

- Docker Desktop, to run the stack
- Node.js 26+ and pnpm 12.31+ (`npm install --global pnpm@12.31.0`), to write code and run the tests

## Setup

```bash
git clone https://github.com/chuanghiduoc/nestjs-fastify-nx.git
cd nestjs-fastify-nx
./scripts/gen-env.sh     # creates .env with generated secrets
./scripts/build-dev.sh   # for hot reload, use ./scripts/dev.sh api
```

`./scripts/build-dev.sh --lite` starts fewer containers: one Redis in place of two, and a Docker volume in place of Garage. Do not use it to test Redis eviction or an S3 policy.

## Services

| Service         | URL                                                      | Credentials                                             |
| --------------- | -------------------------------------------------------- | ------------------------------------------------------- |
| API             | [http://localhost:3000](http://localhost:3000)           | —                                                       |
| API Docs        | [http://localhost:3000/docs](http://localhost:3000/docs) | Development only                                        |
| Mailpit (inbox) | [http://localhost:8025](http://localhost:8025)           | —                                                       |
| Redis Commander | [http://localhost:8081](http://localhost:8081)           | —                                                       |
| Garage S3 API   | [http://localhost:9000](http://localhost:9000)           | `STORAGE_ACCESS_KEY` / `STORAGE_SECRET_KEY` from `.env` |
| PostgreSQL      | localhost:5432                                           | `POSTGRES_USER` / `POSTGRES_PASSWORD` from `.env`       |
| Redis Cache     | localhost:6379                                           | `REDIS_CACHE_PASSWORD` from `.env`                      |
| Redis Queue     | localhost:6380                                           | `REDIS_QUEUE_PASSWORD` from `.env`                      |

## Verify Installation

```bash
curl http://localhost:3000/api/v1/health   # "status":"ok", with one entry for each dependency
```

## Running Tests

```bash
pnpm install
pnpm nx run-many --target=test --all                                          # unit
pnpm nx run-many --target=test --parallel=2 --skip-nx-cache -- integration    # Docker required
pnpm nx run api:e2e                                                           # Docker required
```

## Production env files

Development uses one `.env`. In production, each process has its own file with only the credentials it uses:

| File             | Process             | Credentials                                 |
| ---------------- | ------------------- | ------------------------------------------- |
| `.env.api`       | Fastify API         | session/auth, S3, CORS, API database role   |
| `.env.worker`    | BullMQ worker       | queues, mail, storage, worker database role |
| `.env.scheduler` | cron + outbox relay | queue, storage, scheduler database role     |
| `.env.migration` | Prisma migration    | migration/admin database role               |

`./scripts/gen-env.sh --prod` writes them. Git ignores them; commit only `.env.example`. Read [Deployment](deployment.md) for the procedure and [Security](security.md#infrastructure-credentials-are-split-per-runtime) for the reasons.

## Endpoint map

`/api` is the global prefix and `/v1` is the default version. Errors use `application/problem+json` and include `X-Request-Id`. `/docs` has the complete list.

### REST

| Method         | Endpoint                        | Auth              | Purpose                            |
| -------------- | ------------------------------- | ----------------- | ---------------------------------- |
| `GET`          | `/`                             | public            | service name and version           |
| `GET`          | `/api/v1/health[/live\|/ready]` | public            | health check and probes            |
| `GET`          | `/api/v1/health/dependencies`   | metrics allowlist | BullMQ, PgBouncer, and replica lag |
| `GET`          | `/metrics`                      | metrics allowlist | Prometheus metrics                 |
| `GET`          | `/api/v1/users/me`              | session           | current user                       |
| `PUT`/`DELETE` | `/api/v1/users/{id}/ban`        | platform `ADMIN`  | ban or unban an account            |
| `GET`/`DELETE` | `/api/v1/upload/{id}`           | session           | read or delete a file              |

Tenant endpoints check an organization permission. Only the back-office endpoints for legal terms check the platform role.

| Method                  | Endpoint                                           | Permission                        |
| ----------------------- | -------------------------------------------------- | --------------------------------- |
| `POST`                  | `/api/v1/upload`, `/batch`, `/presign`, `/confirm` | `file:create`                     |
| `GET`                   | `/api/v1/admin/users`                              | `member:read`                     |
| `GET`                   | `/api/v1/organizations/current`                    | `organization:read`               |
| `GET`                   | `/api/v1/organizations/current/deletion`           | `organization:read`               |
| `POST`/`DELETE`         | `/api/v1/organizations/current/deletion`           | `organization:delete`             |
| `POST`                  | `/api/v1/organizations/current/deletion/confirm`   | `organization:delete`             |
| `GET`/`POST`            | `/api/v1/organizations/current/roles`              | `role:read` / `role:create`       |
| `PATCH`/`DELETE`        | `/api/v1/organizations/current/roles/{role}`       | `role:update` / `role:delete`     |
| `GET`/`POST`            | `/api/v1/organizations/current/teams`              | `team:read` / `team:create`       |
| `PATCH`/`DELETE`        | `/api/v1/organizations/current/teams/{id}`         | `team:update` / `team:delete`     |
| `GET`                   | `/api/v1/organizations/current/invitations`        | `invitation:read`                 |
| `DELETE`                | `/api/v1/organizations/current/invitations/{id}`   | `invitation:cancel`               |
| `GET`                   | `/api/v1/audit-logs`                               | `audit_log:read`                  |
| `GET`/`POST`            | `/api/v1/api-keys`                                 | `api_key:read` / `api_key:create` |
| `DELETE`                | `/api/v1/api-keys/{id}`                            | `api_key:revoke`                  |
| `GET`                   | `/api/v1/notifications`, `/unread-count`           | `notification:read`               |
| `POST`                  | `/api/v1/notifications/{id}/read`, `/read-all`     | `notification:update`             |
| `GET`                   | `/api/v1/feature-flags`, `/evaluate`               | `feature_flag:read`               |
| `POST`/`PATCH`/`DELETE` | `/api/v1/feature-flags[/{id}]`                     | `feature_flag:manage`             |
| `GET`                   | `/api/v1/terms`, `/{type}/latest`, `/acceptances`  | `term:read`                       |
| `POST`                  | `/api/v1/terms/{id}/accept`                        | `term:accept`                     |
| `GET`                   | `/api/v1/terms/drafts`                             | platform `ADMIN`                  |
| `POST`                  | `/api/v1/terms[/{id}/publish]`                     | platform `ADMIN`                  |
| `GET`/`DELETE`          | `/api/v1/sessions[/{id}]`                          | `session:read` / `session:revoke` |
| `POST`                  | `/api/v1/sessions/revoke-others`                   | `session:revoke`                  |

The two `GET /api/v1/feature-flags` endpoints also accept an API key (`Authorization: Bearer sk_…` or `X-Api-Key`), because they carry `@AllowApiKey()`.

To upload a file, choose one flow:

```text
Large files, direct to storage:
POST /api/v1/upload/presign { "contentType": "image/png" }
  -> browser POSTs multipart data to the returned url
  -> POST /api/v1/upload/confirm { "key": "uploads/<user>/<organization>/<file>.png" }

Small files, through the api:
POST /api/v1/upload            multipart, field "file"
POST /api/v1/upload/batch      multipart, fields "file"
```

The file is then `READY`. With the opt-in malware scanner it is `VERIFYING`: poll `GET /api/v1/upload/{id}` until `READY`. For the limits and the download URL, read [Storage](environment.md#storage-s3-compatible).

### Authentication

Better Auth serves `/api/auth/*` with cookie sessions:

```text
POST /api/auth/sign-up/email
POST /api/auth/sign-in/email
POST /api/auth/sign-out
GET  /api/auth/get-session
POST /api/auth/request-password-reset
POST /api/auth/reset-password
```

### GraphQL

`POST /graphql`. Introspection is disabled in production. The `users(...)` query needs `member:read`.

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

### WebSocket

Socket.IO uses the path `/ws`. Set `transports: ['websocket']` in every client: the server refuses long polling. A browser on the same origin sends the session cookie; other clients send the session token in `auth.token`.

## Where to find the code

| Concern                                     | Location                                       |
| ------------------------------------------- | ---------------------------------------------- |
| HTTP bootstrap, CORS, Helmet, rate limiting | `apps/api/src/bootstrap/configure-http-app.ts` |
| Business contexts, one folder each          | `libs/modules/src/<context>`                   |
| Roles, teams, invitations                   | `libs/modules/src/organizations`               |
| Features that join several contexts         | `libs/composition`                             |
| Sessions and role guards                    | `libs/infra/src/auth`                          |
| Database, Redis, mail and S3 adapters       | `libs/infra/src`                               |
| Permissions of each resource                | `libs/shared/src/lib/permission-catalog`       |
| Prisma contract and migrations              | `prisma/`                                      |
| Queue processing                            | `apps/worker`                                  |
| Cron jobs and outbox relay                  | `apps/scheduler`                               |
| Shared DTOs, errors, OpenAPI decorators     | `libs/contracts`                               |
| Generated REST client                       | `libs/api-client`                              |

After a change of a DTO or a controller, run `pnpm codegen:full`.

## Understand the codebase

Read in this order:

1. [Architecture](architecture.md): layout, layers, boundaries and the API contract.
2. [Domain Module Anatomy](domain-module-anatomy.md): each file of a module.
3. [Creating a Module](creating-a-module.md): how to add a context.

## When something breaks

Read [Troubleshooting](troubleshooting.md).
