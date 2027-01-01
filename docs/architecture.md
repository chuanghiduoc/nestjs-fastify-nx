# Architecture

## Monorepo Structure

```
apps/
  api/            HTTP + GraphQL + WebSocket (NestJS + Fastify)
  worker/         BullMQ consumer
  scheduler/      cron tasks and the outbox relay
  migration/      one-shot prisma db migrate + optional seed
libs/
  modules/        bounded contexts, one folder each in src/ (one Nx project, one package)
  composition/    orchestrators across contexts, one Nx project each (admin)
  infra/          adapters, one folder each in src/ (one Nx project, one package)
  core/           ports of technical capabilities, DomainException, base classes
  contracts/      shared DTOs, error catalog, i18n keys
  shared/         pure utilities, permission catalog, queue names, event names
  testing/        Testcontainers, module harness, DatabaseCleaner
  api-client/     REST client that Orval generates for frontends
prisma/           contract.prisma, migrations/, seed.mjs
docker/           compose files and service configuration
scripts/          environment, build, development and security scripts
tools/generators/ module generator and the custom ESLint rules
```

| Context         | Owns                                                      |
| --------------- | --------------------------------------------------------- |
| `users`         | Profile, bans, purge of inactive accounts                 |
| `sessions`      | The caller's own sessions: list and revoke                |
| `organizations` | Members, custom roles, teams, invitations                 |
| `api-keys`      | Machine credentials                                       |
| `audit-log`     | Rows that an event listener writes, and the read API      |
| `notifications` | In-app notifications that domain events create            |
| `feature-flags` | Flags for each organization, with a deterministic rollout |
| `terms`         | Legal documents and the acceptance of each user           |
| `upload`        | Files: presign, multipart, verification                   |

### Layered view

Dependencies point down only:

```
apps  →  composition  →  modules  →  infra  →  core · contracts  →  shared
```

A layer can also skip a level, for example `apps → infra`. The [tag matrix](#module-boundary-rules)
lists each permitted edge.

## Domain Module Layout (DDD + Hexagonal)

A context is a folder `libs/modules/src/<context>/`. Its import path is
`@nestjs-fastify-nx/modules/<ctx>`. It starts as a flat **leaf**, and becomes an **engine** with DDD
subfolders only when invariants or listeners need them. Read
[Domain Module Anatomy](./domain-module-anatomy.md) for each kind of file.

The adapters have the same shape: `libs/infra/src/<folder>/` is `@nestjs-fastify-nx/infra/<folder>`.
The folders are `auth`, `authorization`, `database`, `i18n`, `mail`, `messaging`, `observability`,
`redis` and `storage`. The only deeper paths are `infra/auth/testing` and
`infra/authorization/testing`.

[Better Auth](https://better-auth.com) owns login, logout and tokens. A context only reads the
session that `BetterAuthGuard` resolved.

## Module Boundary Rules

`@nx/enforce-module-boundaries` enforces the edges between tags (`eslint.config.mjs`):

| Source tag          | Allowed dependencies                                 |
| ------------------- | ---------------------------------------------------- |
| `scope:api`         | modules, composition, infra, core, shared, contracts |
| `scope:worker`      | modules, infra, core, shared, contracts              |
| `scope:scheduler`   | modules, infra, core, shared, contracts              |
| `scope:migration`   | none                                                 |
| `scope:composition` | modules, composition, infra, core, shared, contracts |
| `scope:modules`     | infra, core, shared, contracts                       |
| `scope:infra`       | infra, core, shared, contracts                       |
| `scope:core`        | shared                                               |
| `scope:contracts`   | shared                                               |
| `scope:shared`      | none                                                 |
| `scope:client`      | shared, contracts                                    |
| `scope:tools`       | none                                                 |
| `scope:testing`     | modules, infra, core, shared, contracts              |

`libs-groups/no-cross-context-imports` enforces the edges between folders of one group:

- **`modules`**: a context imports only the `contract/` of another context, along an edge in
  `CONTRACT_EDGES` or `contractEdges` (`project.map.mjs`).
- **`infra`**: only `auth → database, i18n`, `authorization → auth, database` and
  `messaging → database`, plus the `infraEdges` of `project.map.mjs`.

### Why `scope:composition`?

A route that combines several contexts goes in a composition lib. The flow is one-way: a context never
imports a composition lib. For example, `admin` imports `OrganizationsModule` and dispatches its
queries, and `organizations` does not know about it.

### Test files

`*.spec.ts` and `e2e/**` can cross a boundary and import `scope:testing`. In `testing/**`, a file can
have any name and import any npm package, but the Nx tags, the edges between contexts and the table
owners still apply.

## Auth Flow

Better Auth is mounted at `/api/auth/*` and owns the session schema, the password hashes (scrypt) and
the cookie. For sign-up, sign-in, sessions and two-factor sign-in, read
[Authentication](./authentication-flow.md).

### Guard chain

Five `APP_GUARD` providers run in this order (`apps/api/src/app/app.module.ts`). Do not change the order.

| #   | Guard               | Question                                                               |
| --- | ------------------- | ---------------------------------------------------------------------- |
| 1   | `GqlThrottlerGuard` | Is the caller over its rate limit?                                     |
| 2   | `ApiKeyGuard`       | Is there an API key, is it live, and does this route accept one?       |
| 3   | `BetterAuthGuard`   | Is there a valid session? Skipped when step 2 verified a key           |
| 4   | `RolesGuard`        | Platform axis: does `User.role` satisfy `@Roles()`?                    |
| 5   | `PermissionGuard`   | Organization axis: does the principal hold the `@RequirePermission()`? |

- `ApiKeyGuard` must run before `BetterAuthGuard`, or a machine caller without a cookie is refused.
- `PermissionGuard` must run last, because it needs the principal of step 2 or 3.
- For a WebSocket frame, guards 1 to 3 return early: the socket.io layer authenticates the connection
  (`apps/api/src/websocket/ws-auth.adapter.ts`). `RolesGuard` reads the user of the socket.
  `PermissionGuard` refuses a handler that declares `@RequirePermission()`.

### Tokenized email flows (password reset, email verify, account delete)

The backend makes the token, queues the email and validates the token. The frontend owns each page.
The link in the email is `${FRONTEND_BASE_URL}<page>?token=<t>`.

| Flow                  | Frontend page          | The page calls                                                     |
| --------------------- | ---------------------- | ------------------------------------------------------------------ |
| Password reset        | `/reset`               | `POST /api/auth/reset-password` with `token`, `newPassword`        |
| Email verification    | `/verify-email`        | `GET /api/auth/verify-email?token=<t>`                             |
| Account deletion      | `/delete-account`      | `POST /api/auth/delete-user` with `token`                          |
| Organization deletion | `/delete-organization` | `POST /api/v1/organizations/current/deletion/confirm` with `token` |

- `/reset` shows a form. `/delete-account` and `/delete-organization` need only a confirm button. `/verify-email`
  needs a confirm button and a sign-in step.
- On failure, show the error of the API. After `/reset` and `/delete-account`, go to sign-in. After `/verify-email`,
  the person is already signed in: continue in the application. One link to this page is different: the first link of
  an address change works without a session and only sends a second message to the new address. Ask the person to
  open that message.
- `/verify-email` needs the session of the account. If the API answers `401` with the code `UNAUTHORIZED`, ask
  the person to sign in, then send the same token again. Read
  [An email link needs the session of its account](./authentication-flow.md#an-email-link-needs-the-session-of-its-account).
- `/delete-organization` needs the session of the member who asked, with the same active organization. On
  success, show the `deleteAfter` of the response instead. Read
  [Delete an organization](./authentication-flow.md#delete-an-organization).
- Do not store the token. A reset token is valid for 1 hour, a verification token and an
  organization deletion token for 24 hours.
- In production, boot fails without `FRONTEND_BASE_URL`. In development, it falls back to
  `BETTER_AUTH_URL`, or to the origin of the API, with a warning. The mail is still sent, but its link
  answers 404.

### Auth rate limit

`@fastify/rate-limit` limits the credential routes, and the routes that send mail or need no session, by client
network. It limits the other `/api/auth/*` routes by session. The routes that name an address also have a bucket
for each account. For the routes and the variables, read
[Rate Limiting](./environment.md#rate-limiting--request-body-limits).

- Register the limiter before the Better Auth handler. That handler calls `reply.hijack()`, which skips
  `ThrottlerGuard`.
- A path under `/api/auth/` that is not canonical answers 404.

## Pagination Strategy

Lists use a **cursor**. An offset reads and discards all earlier rows, and `COUNT(*)` on a filtered
table is a hot path. A cursor starts at the next row through the B-tree index.

```text
cursor = base64url("${createdAt.toISOString()}:${id}")
```

- `id` (UUIDv7) separates rows with the same `createdAt`. A cursor of the bare id repeats rows.
- Use `encodeCursor`, `lastCursorOf` and `takePage` from `@nestjs-fastify-nx/shared`, and
  `decodeStartingAfter` from `@nestjs-fastify-nx/core`.
- The query is `CursorPaginationDto`: `limit` and `startingAfter`, forward only.
- `totalCount`, `page` and `pageSize` are omitted. An absent `totalCount` means "unknown".
- Use an offset only for a real jump-to-page screen on a small table, and document the reason on the
  controller. No endpoint uses it, so `libs/contracts` has no request DTO for it.

## API Response Contract

### Success

A 2xx response is the resource itself, without a `{ data, meta }` envelope. A list is a
`ListResponseDto<T>`, which `@ApiPaginatedResponse(ItemDto)` documents:

```json
{
  "object": "list",
  "url": "/api/v1/admin/users",
  "data": [],
  "hasMore": false,
  "lastCursor": null
}
```

### Errors

All errors are RFC 9457 `application/problem+json`. Read [Error handling](./error-handling.md).

`requestId` in the body equals the `X-Request-Id` header, the log lines, the traces and the Sentry
events of the request. The API accepts an inbound `X-Request-Id` or makes a new id.

> **Better Auth boundary:** `/api/auth/*` keeps the native `{ message, code }` body of Better Auth for a
> 4xx. A 5xx becomes a generic problem body.

### Naming conventions

| Surface      | Style      | Example             |
| ------------ | ---------- | ------------------- |
| JSON keys    | camelCase  | `requestId`         |
| Error `code` | snake_case | `validation_failed` |
| HTTP headers | kebab-case | `X-Request-Id`      |

## Eventing

`outbox_events` holds each domain event. It is a transfer point, not a queue: read
[What the outbox is for](./code-standards.md#what-the-outbox-is-for).

1. A write adds the event row in the transaction of the state change. A PostgreSQL trigger does this for
   the tables that Better Auth writes. For all other tables, a command handler publishes through
   `EVENT_PUBLISHER_PORT` inside `transaction()` of `TRANSACTION_PORT`.
2. `OutboxRelayService` in the **scheduler** claims the pending rows and publishes them to the listeners
   in its process, at least once. Without the scheduler, no listener receives an event.
3. A listener writes a row of its context, or adds a BullMQ job with a deterministic job id.
4. The **worker** runs the job.

The upload context does not use the outbox to start a file scan. The confirm command and a scheduled
command add the job through a dispatcher.

## Spec export & API codegen

`pnpm codegen:full` boots `CodegenAppModule`, writes the OpenAPI spec and runs Orval, which generates
`libs/api-client`. `CodegenAppModule` (`apps/api/src/common/swagger/codegen-app.module.ts`) has no
Socket.io, GraphQL, Sentry or metrics, so it opens no connection. Add each new context to it and to
`AppModule`.

## Connection Pooling

The default is a direct connection to PostgreSQL. For the pooler options and the sizing formula, read
[Deployment → Connection Pooling](./deployment.md#connection-pooling).

## Database Topology — Write/Read Split

`PrismaService` has a write client (`DATABASE_URL`) and a read client (`DATABASE_REPLICA_URL`). Without
a replica, both are the same client and no second pool opens.

A repository uses `writeTarget()`, `readTarget()` or `runTenantScoped()`, never the raw clients: only
these accessors join the open transaction. Read
[Read Replica Routing](./code-standards.md#read-replica-routing) before you select one.

**Primary:**

| Consumer                                              | Reason                                         |
| ----------------------------------------------------- | ---------------------------------------------- |
| Better Auth                                           | It reads the session immediately after sign-in |
| Outbox relay, and each transaction                    | The claim and the writes need the latest rows  |
| `findById` of each repository                         | A request can read its own write               |
| Session list, API key list                            | A revoked item must not show as live           |
| Invitation list                                       | A canceled invitation must not show as pending |
| Unread count of notifications                         | A read notification must not count             |
| Draft terms, and `GET /api/v1/feature-flags/evaluate` | The latest state is necessary                  |

**Replica, if one is configured:** the lists of members, organization roles, teams, feature flags, audit
logs and notifications, the published terms, and the term acceptances of the caller.

A replica that does not answer has no fallback: these lists answer `503`. To restore them, remove
`DATABASE_REPLICA_URL` and restart the api.

### Health monitoring

`/health/dependencies` checks the replica. This is not the readiness probe, so a lag does not remove
each pod from the load balancer. The check fails when:

- the lag is more than `DB_REPLICATION_LAG_THRESHOLD_MS` (30 s);
- the replica is unreachable, or has replayed no WAL since it started;
- the node is no longer in recovery, for example after a failover.

The lag is 0 when the WAL receiver is connected and all received WAL is replayed.
