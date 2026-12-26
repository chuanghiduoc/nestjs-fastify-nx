# Architecture

## Monorepo Structure

```
nestjs-fastify-nx/
├── apps/
│   ├── api/          # HTTP + GraphQL + WebSocket entrypoint (NestJS + Fastify)
│   ├── worker/       # BullMQ consumer
│   ├── scheduler/    # Scheduled tasks (@nestjs/schedule)
│   └── migration/    # One-shot prisma migrate deploy + optional seed
├── libs/
│   ├── modules/      # Bounded contexts (DDD) — ONE group project + workspace package
│   │   └── src/
│   │       ├── users/           # user profile, admin listing
│   │       ├── audit-log/       # event listener writes rows; RLS-bound read API
│   │       ├── upload/          # multipart handler, file processing
│   │       ├── organizations/   # custom roles, teams, invitations, current org
│   │       ├── api-keys/        # machine credentials
│   │       ├── notifications/   # in-app notifications fed by domain events
│   │       ├── feature-flags/   # per-organization flags, deterministic rollout
│   │       ├── terms/           # legal documents + per-user acceptance
│   │       └── sessions/        # the caller's own sessions: list and revoke
│   ├── composition/   # Cross-cutting aggregators (scope:composition)
│   │   └── admin/     # admin surface + Bull Board (scope:composition tag; composed into api)
│   ├── infra/        # Adapters — ONE group project + workspace package
│   │   └── src/
│   │       ├── auth/           # Better Auth integration, BetterAuthGuard, RolesGuard
│   │       ├── authorization/  # PBAC adapters + PermissionGuard
│   │       ├── database/       # Prisma service + module
│   │       ├── i18n/           # locale resolution + validation message keys used by the error filter
│   │       ├── redis/          # Cache + Queue modules + DLQ helpers
│   │       ├── messaging/      # Event bus, transactional outbox publisher + relay
│   │       ├── mail/           # SMTP adapter (nodemailer)
│   │       ├── storage/        # S3 and local-disk adapters of StoragePort (the port is in libs/core)
│   │       └── observability/  # OpenTelemetry SDK bootstrap, metrics, Sentry init
│   ├── core/         # Cross-cutting: base classes, decorators, errors
│   ├── shared/       # Pure utilities (uuid v7, pagination, queue names)
│   ├── contracts/    # Cross-module DTOs, integration event schemas
│   ├── testing/      # Testcontainers, module harness, DatabaseCleaner
│   └── api-client/   # Orval-generated REST client (consumed by frontends)
├── prisma/           # schema.prisma, migrations/, seed.mjs
├── docker/           # compose.yml, compose.dev.yml, compose.prod.yml, compose.test.yml
├── scripts/          # build-dev.sh, build-prod.sh, security/*
├── tools/generators/ # Nx generator: @nestjs-fastify-nx/tools-generators:module
└── docs/             # this folder
```

### Layered view

The runnable apps sit on top; dependencies flow strictly downward. Nothing in a
lower layer ever imports something above it.

```mermaid
flowchart TD
    subgraph apps["apps/ · runnable entrypoints"]
        direction LR
        api["api<br/>HTTP · GraphQL · WS"]
        worker["worker<br/>BullMQ consumer"]
        scheduler["scheduler<br/>cron jobs"]
        migration["migration<br/>prisma deploy"]
    end

    comp["libs/composition/ · scope:composition<br/>(admin · Bull Board)"]

    subgraph modules["libs/modules/src/ · one group project · scope:modules"]
        direction LR
        users["users"]
        audit["audit-log"]
        upload["upload"]
        orgs["organizations"]
        apikeys["api-keys"]
        notif["notifications"]
        flags["feature-flags"]
        terms["terms"]
        sess["sessions"]
    end

    subgraph infra["libs/infra/src/ · one group project · scope:infra"]
        direction LR
        infraAuth["auth"]
        infraAuthorization["authorization"]
        database["database"]
        i18n["i18n"]
        redis["redis"]
        messaging["messaging"]
        storage["storage"]
        mail["mail"]
        observability["observability"]
    end

    subgraph foundation["libs/core · contracts · shared"]
        direction LR
        core["core"]
        contracts["contracts"]
        shared["shared"]
    end

    apps --> comp
    apps --> modules
    apps --> infra
    comp --> modules
    modules --> infra
    infra --> foundation
    modules --> foundation

    classDef appBox fill:#1e3a8a,stroke:#1e40af,color:#fff;
    classDef compBox fill:#7c2d12,stroke:#9a3412,color:#fff;
    classDef modBox fill:#065f46,stroke:#047857,color:#fff;
    classDef infraBox fill:#4338ca,stroke:#4f46e5,color:#fff;
    classDef baseBox fill:#374151,stroke:#4b5563,color:#fff;
    class api,worker,scheduler,migration appBox;
    class comp compBox;
    class users,audit,upload,orgs,apikeys,notif,flags,terms,sess modBox;
    class infraAuth,infraAuthorization,database,i18n,redis,messaging,storage,mail,observability infraBox;
    class core,contracts,shared baseBox;
```

## Domain Module Layout (DDD + Hexagonal)

Every bounded context is a **folder** under `libs/modules/src/<context>/` — the
whole group is one Nx project (`modules`, tag `scope:modules`) and one workspace
package whose `exports` map resolves `@nestjs-fastify-nx/modules/<ctx>` to the
folder's `index.ts`. Two tiers share that folder shape:

A context starts as a **leaf**: a flat folder where each DDD layer is a file role (entity, repository
port, one colocated command or query file per operation, controller, DTO, Prisma adapter, module,
barrel). A context that grows real invariants or listeners is promoted to an **engine**: the same
folder grows only the DDD subfolders it needs (`domain/`, `application/`, `infrastructure/`,
`presentation/`, `testing/`). Command and query files stay colocated, and specs stay next to their
sources.

**New to the codebase?** [`domain-module-anatomy.md`](./domain-module-anatomy.md)
walks through every file role one-by-one — what it is, why it exists, when you
create one, and how to wire it — using the real `users` and `sessions` folders as
the examples.

**Infra group** — `libs/infra/src/<folder>/` is the adapter counterpart: one Nx
project (`infra`, tag `scope:infra`) and one workspace package whose `exports`
map resolves `@nestjs-fastify-nx/infra/<folder>` to that folder's `index.ts`
(plus `@nestjs-fastify-nx/infra/auth/testing` and
`@nestjs-fastify-nx/infra/authorization/testing`). The nine folders are
`auth`, `authorization`, `database`, `i18n`, `mail`, `messaging`,
`observability`, `redis`, `storage`. Sibling folders may import only along the documented DAG —
`auth → database, i18n`, `authorization → auth, database`, `messaging →
database`; every other cross-folder import is an error. Cross-group imports
(`modules → infra`) are allowed and stay with `@nx/enforce-module-boundaries`.

Authentication is delegated to [Better Auth](https://better-auth.com) (mounted by
`libs/infra/src/auth`), so feature modules do not own login/logout flows or token
adapters — they only consume the resulting session via `BetterAuthGuard`.

## Module Boundary Rules

Scope-level edges are enforced by `@nx/enforce-module-boundaries`; the edges
**between folders** inside a group are enforced by the custom
`libs-groups/no-cross-context-imports` rule (see `eslint.config.mjs`). In the
`modules` group, a context imports only the `contract/` of another context, along an
edge that `CONTRACT_EDGES` or `contractEdges` in `project.map.mjs` declares. The `infra` group allows only its documented DAG — `auth → database, i18n`, `authorization → auth,
database`, `messaging → database`:

| Source tag          | Allowed dependencies                                 |
| ------------------- | ---------------------------------------------------- |
| `scope:api`         | modules, composition, infra, core, shared, contracts |
| `scope:worker`      | modules, infra, core, shared, contracts              |
| `scope:scheduler`   | modules, infra, core, shared, contracts              |
| `scope:migration`   | _(empty — intentional; thin prisma deploy wrapper)_  |
| `scope:composition` | modules, composition, infra, core, shared, contracts |
| `scope:modules`     | infra, core, shared, contracts                       |
| `scope:infra`       | infra, core, shared, contracts                       |
| `scope:core`        | shared                                               |
| `scope:contracts`   | shared                                               |
| `scope:shared`      | _(empty — leaf of the graph)_                        |
| `scope:client`      | shared, contracts _(generated API client)_           |
| `scope:tools`       | _(empty — generators depend on nothing internal)_    |
| `scope:testing`     | modules, infra, core, shared, contracts              |

Visualised — solid arrows are allowed dependencies; the dashed crossed arrow is
the one rule the linter exists to enforce:

```mermaid
flowchart TD
    api["scope:api"]
    worker["scope:worker"]
    scheduler["scope:scheduler"]
    comp["scope:composition"]

    subgraph bc["libs/modules/src/ · one group project · bounded contexts"]
        direction LR
        m1["users"]
        m2["audit-log"]
        m3["organizations"]
    end

    infra["scope:infra"]
    core["scope:core"]
    contracts["scope:contracts"]
    shared["scope:shared"]

    api --> comp
    api --> bc
    api --> infra
    worker --> bc
    worker --> infra
    scheduler --> bc
    scheduler --> infra
    comp --> bc
    bc --> infra
    infra --> core
    infra --> contracts
    infra --> shared
    core --> shared
    contracts --> shared

    m1 -. "❌ NEVER" .-x m2

    linkStyle 14 stroke:#dc2626,stroke-width:2px;
```

### Why `scope:composition`?

A bounded context sees another context only through its `contract/` and its
events. When a feature genuinely needs to combine multiple
contexts (e.g. an admin dashboard that lists users _and_ audit logs), it lives
in a **composition lib** tagged `scope:composition`. Flow is one-way:
composition → modules. A feature module can never import a composition lib.

This is the rule that the `admin` composition lib follows: it imports `OrganizationsModule`,
dispatches its queries and exposes admin-only routes, but `organizations` knows nothing about it.

### Test files

The boundary rules apply to production code. `*.spec.ts` and `e2e/**/*.ts` may cross a boundary and
may import `scope:testing` (Testcontainers helpers, fixtures). In `testing/**`, a file can have any
name and import any npm package. The Nx tags, the edges between contexts and the table owners still
apply there.

## Auth Flow

Authentication is handled end-to-end by [Better Auth](https://better-auth.com),
mounted at `/api/auth/*` by `BetterAuthModule` (in `libs/infra/src/auth`). It owns
the session schema, password hashing (scrypt via `better-auth/crypto`), and
cookie issuance. In development, `/docs` shows its endpoints together with the endpoints of the API.

```
POST /api/auth/sign-up/email → Better Auth
  → creates the User row
    → Postgres trigger writes users.registered to outbox_events (same transaction)
  → session policy dispatches EnsurePersonalOrganizationCommand (personal workspace + owner)
  → creates the Session row with activeOrganizationId
  → sets `better-auth.session_token` cookie
later, in the scheduler:
  → OutboxRelayService claims the row and publishes it
    → UserRegisteredListener enqueues an EMAIL_NOTIFICATION job
    → worker process consumes the job and sends the welcome email

POST /api/auth/sign-in/email → Better Auth
  → verifies password, rotates session, sets cookie

POST /api/auth/sign-out → Better Auth
  → invalidates session row, clears cookie

GET /api/v1/users/me → UsersController.getProfile (BetterAuthGuard)
  → guard validates `better-auth.session_token`, attaches user to request
  → QueryBus.execute(GetUserProfileQuery) → GetUserProfileHandler → UserRepository.findById()

GET /api/v1/admin/users → AdminUsersController.list (BetterAuthGuard + PermissionGuard)
  → PermissionGuard resolves `member:read` for (user, active organization) and 403s without it
  → QueryBus.execute(ListMembersQuery) → ListMembersHandler (cursor-paginated)

GET /api/v1/feature-flags (Authorization: Bearer sk_…) → FeatureFlagsController.list
  → ApiKeyGuard verifies the digest, stamps req.apiKey, BetterAuthGuard steps aside
  → PermissionGuard builds an api_key principal and checks `feature_flag:read` against its scopes
```

### Guard chain

Five `APP_GUARD` providers run in this order (`apps/api/src/app/app.module.ts`), and the order is
load-bearing:

| #   | Guard               | Answers                                                                      |
| --- | ------------------- | ---------------------------------------------------------------------------- |
| 1   | `GqlThrottlerGuard` | Is this caller over their rate budget?                                       |
| 2   | `ApiKeyGuard`       | Was an API key presented, is it live, and does this route accept one?        |
| 3   | `BetterAuthGuard`   | Is there a valid session cookie? Skipped entirely when step 2 verified a key |
| 4   | `RolesGuard`        | Platform axis — does `User.role` satisfy `@Roles()`?                         |
| 5   | `PermissionGuard`   | Organization axis — does the principal hold the `@RequirePermission()`?      |

`ApiKeyGuard` must precede `BetterAuthGuard`: it is what lets a machine caller through without a
cookie. `PermissionGuard` must come last because it needs the principal either of the two produced.
On `context.getType() === 'ws'` the first three return early, because the socket.io layer authorizes
WebSocket frames. `RolesGuard` applies `@Roles()` to the user of the socket. `PermissionGuard` refuses
a handler that declares `@RequirePermission()`.

Sign-up traces the full event chain — note the Postgres trigger writes the
outbox row inside Better Auth's own transaction, so the event can never be lost:

```mermaid
sequenceDiagram
    autonumber
    actor U as Client
    participant BA as Better Auth<br/>/api/auth/*
    participant PG as Postgres
    participant OB as outbox_events
    participant Q as BullMQ
    participant W as worker

    U->>BA: POST /sign-up/email
    BA->>PG: INSERT User + Session
    PG-->>OB: trigger writes UserRegistered (same tx)
    BA-->>U: 200 · Set-Cookie better-auth.session_token
    OB-->>Q: relay publishes, UserRegisteredListener enqueues EMAIL_NOTIFICATION
    Q->>W: deliver job
    W->>U: welcome email (SMTP)

    Note over U,BA: later request
    U->>BA: GET /api/v1/users/me (cookie)
    BA->>BA: BetterAuthGuard validates session
    BA-->>U: 200 · UserProfileDto
```

## Pagination Strategy

**Cursor pagination is the standard for large-table list endpoints** in this codebase.

### Why cursor, not offset

Offset pagination (`LIMIT n OFFSET k`) costs increase linearly with page depth — at page 500
the DB scans and discards 500 × pageSize rows before returning results. `COUNT(*)` on a
filtered table forces a full index scan that no connection pool can amortise.

Cursor pagination (`WHERE (createdAt, id) < ($cursor_ts, $cursor_id) LIMIT n`) is `O(1)`
regardless of dataset size because it drives a B-tree seek directly to the continuation point.

### Cursor encoding

```text
cursor = base64url("${createdAt.toISOString()}:${id}")
```

`createdAt` is the primary sort field (B-tree index exists). `id` (UUIDv7) is the
monotonic tie-breaker — two rows with identical `createdAt` still produce distinct cursors
because UUIDv7 encodes millisecond time in its prefix.

Helpers: `encodeCursor` / `decodeCursor` in `@nestjs-fastify-nx/shared`.

### Response shape (Stripe-style)

```json
{ "object": "list", "url": "/api/v1/admin/users", "data": [...], "hasMore": true }
```

`totalCount`, `page`, and `pageSize` are **omitted** — `COUNT(*)` on large tables is a
hot-path bottleneck. Clients navigate via `hasMore` + the encoded cursor from the last item.

### When to use offset instead

Offset pagination is acceptable only for genuinely small tables (e.g. per-user settings,
a handful of org members) where the scan cost is negligible. Add it on demand per endpoint;
do not make it the default.

### Tokenized email flows (password reset, email verify, account delete)

These three flows split responsibility between FE and BE. Backend mints a
short-lived token, signs it, dispatches the email, and validates the token
on the follow-up POST. Frontend owns every page the user actually sees.

```
            ┌────────────── BACKEND (NestJS) ──────────────┐
user clicks │ POST /api/auth/request-password-reset        │
"forgot"    │   ↓ Better Auth mints token + persists hash  │
in FE       │   ↓ sendResetPassword callback fires         │
            │   ↓ enqueues BullMQ EMAIL_NOTIFICATION job   │
            │   ↓ worker → SMTP → mailbox                  │
            └──────────────────┬───────────────────────────┘
                               ↓
            mail body links: ${FRONTEND_BASE_URL}/reset?token=<t>
                               ↓ user clicks
            ┌────────────── FRONTEND (SPA) ────────────────┐
            │ GET /reset?token=<t>                         │
            │   ↓ read token from URL                      │
            │   ↓ render <form> for new password           │
            │   ↓ on submit:                               │
            │       POST /api/auth/reset-password          │
            │       { token, newPassword }                 │
            └──────────────────┬───────────────────────────┘
                               ↓
            ┌────────────── BACKEND ───────────────────────┐
            │ Better Auth validates token + hashes pwd     │
            │ → 200 OK, user can now sign in               │
            └──────────────────────────────────────────────┘
```

As a sequence — backend mints/validates the token, frontend owns every page the
user sees:

```mermaid
sequenceDiagram
    autonumber
    actor U as User
    participant BE as Backend (NestJS)
    participant Q as BullMQ + worker
    participant FE as Frontend (SPA)

    U->>BE: POST /api/auth/request-password-reset
    BE->>BE: mint + persist token hash
    BE->>Q: enqueue EMAIL_NOTIFICATION
    Q-->>U: email links ${FRONTEND_BASE_URL}/reset?token=t
    U->>FE: GET /reset?token=t
    FE-->>U: render new-password form
    U->>FE: submit new password
    FE->>BE: POST /api/auth/reset-password { token, newPassword }
    BE->>BE: validate token + hash password
    BE-->>FE: 200 OK → redirect to sign-in
```

The same shape applies to the other two flows:

| Flow                   | FE page (must exist)        | API endpoint that the page calls    |
| ---------------------- | --------------------------- | ----------------------------------- |
| Password reset         | `/reset?token=<t>`          | `POST /api/auth/reset-password`     |
| Email verification     | `/verify-email?token=<t>`   | `GET /api/auth/verify-email?token=` |
| Delete-account confirm | `/delete-account?token=<t>` | `POST /api/auth/delete-user`        |

**Configuration**:

- `FRONTEND_BASE_URL` is the SPA origin (e.g. `https://app.example.com`).
- In production, boot fails if it is unset — the backend has no UI to fall
  back to and a stale `BETTER_AUTH_URL` link would 404 in the browser.
- In dev, missing `FRONTEND_BASE_URL` falls back to `BETTER_AUTH_URL` with a
  runtime warning; the link itself will 404 in a real browser, but the
  dispatcher path (callback → BullMQ → SMTP → Mailpit) can still be
  smoke-tested.

**FE responsibilities (checklist for the consuming SPA)**:

- Render three pages: `/reset`, `/verify-email`, `/delete-account`.
- Read `?token=` from the URL on mount.
- For password reset, render a form and POST `{ token, newPassword }` to
  `/api/auth/reset-password`. For the other two, a single confirm button is
  enough. Call `GET /api/auth/verify-email?token=<t>`, or POST `{ token }` to
  `/api/auth/delete-user`.
- Show the API error (RFC 9457 `code` / `detail`) on failure; redirect to
  sign-in on success.
- Never store the token anywhere — it is single-use and short-lived (1 h
  for reset, 24 h for verify, configurable in `better-auth.config.ts`).
  WebSocket upgrades go through `createWsAuthMiddleware` which validates the
  same session cookie — see `apps/api/src/websocket/ws-auth.adapter.ts`.

**Auth rate-limit**: `@fastify/rate-limit` guards `/api/auth/*` on two levels.
Every route is limited by client network (IPv4 address or IPv6 /64): the STRICT
routes (the credential and account routes of `STRICT_RATE_LIMITED_AUTH_PATHS`)
allow `AUTH_IP_RATE_LIMIT_MAX` (50) per `AUTH_RATE_LIMIT_WINDOW_MS`, and every
other `/api/auth/*` route, including `organization/invite-member`, allows
`AUTH_SESSION_RATE_LIMIT_MAX` (60) per `AUTH_SESSION_RATE_LIMIT_WINDOW_MS`. The
routes that name an address in the body (`sign-in/email`, `sign-up/email`,
`request-password-reset`, `send-verification-email`, `organization/invite-member`
and `change-email`) also have a per-route account bucket of `AUTH_RATE_LIMIT_MAX`
(5) per `AUTH_RATE_LIMIT_WINDOW_MS` for one normalized address (`email`, or
`newEmail` on `change-email`), so one address cannot be tried from many networks.
The bucket counts every request admitted by the network limit that carries the
field; only a successful sign-in clears its own bucket. A non-canonical path under `/api/auth/` answers 404.
Exceeding a limit returns 429 as `application/problem+json`. Registration must
precede the betterAuthHandler hook: it calls `reply.hijack()`, which skips
NestJS's ThrottlerGuard entirely.

## API Response Contract

The HTTP surface follows two complementary conventions, both designed so the
frontend can rely on a single rendering path.

### Success — direct (Stripe-style)

Successful 2xx responses return the resource **directly**, with no `{ data, meta }`
envelope:

```json
GET /api/v1/users/me  → 200
{
  "id": "019dd1a5-9235-70db-8d57-54ef901d8185",
  "email": "me@example.com",
  "name": "Me",
  "role": "USER"
}
```

List endpoints wrap items in `ListResponseDto<T>` (Stripe / Linear-style envelope)
— declared via `@ApiPaginatedResponse(ItemDto)` from
`@nestjs-fastify-nx/contracts`:

```json
GET /api/v1/admin/users?limit=20&startingAfter=MjAyNi0wNS0xOVQwMzowNTowMC4wMDBaOjAxOTczMmRi  → 200
{
  "object": "list",
  "url": "/api/v1/admin/users",
  "data": [ … ],
  "hasMore": true,
  "lastCursor": "MjAyNi0wNS0xOVQwMzowNTowMC4wMDBaOjAxOTczMmRi"
}
```

This endpoint is cursor-only; `page`/`pageSize`/`totalCount` are omitted. Offset pagination is
reserved for true jump-to-page UX and documented on the controller that uses it.

Pagination conventions:

- **Page-based**: query `page` + `pageSize`; response carries matching `page` + `pageSize` +
  `totalCount`. No endpoint uses it, so `libs/contracts` has no request DTO for it.
- **Cursor-based** (`CursorPaginationDto`, preferred for high-volume endpoints):
  query `limit` + `startingAfter` (forward-only); response carries `hasMore`
  and omits `page` / `pageSize` / `totalCount`.
- **Offset-based**: query `limit` + `offset` — only adopt when neither of the
  above fits.

### Errors — RFC 9457 Problem Details

All error responses (400/401/403/404/409/413/415/422/429/5xx) use
`Content-Type: application/problem+json` with a stable shape:

```json
{
  "type": "/errors/validation-failed",
  "title": "Validation failed",
  "status": 422,
  "code": "validation_failed",
  "detail": "One or more fields did not pass validation.",
  "instance": "/api/v1/users",
  "requestId": "019dd1a5-9235-70db-8d57-54ef901d8185",
  "timestamp": "2026-04-30T22:28:27.356Z",
  "errors": [{ "path": "email", "code": "invalid_email", "message": "email must be an email" }]
}
```

- `code` values are **snake_case** stable strings (see `ERROR_CODES` in
  `libs/contracts/src/lib/errors/error-codes.ts`) — frontends use them as i18n
  keys and switch-case discriminators. Override the docs URL via
  `ERROR_DOCS_BASE_URL`.
- `errors[]` is a **flat** list shared by validation (422) and
  `DomainException` (kind → 422/409/404/403/400 — throw from domain/application code; see [error-handling.md](./error-handling.md)).
- `requestId` mirrors the `X-Request-Id` response header — the same id appears
  in pino logs, OpenTelemetry traces, and Sentry events for cross-system
  correlation. The `CorrelationIdMiddleware` accepts an inbound `X-Request-Id`
  or generates a UUID v7.

> **Better Auth boundary:** `/api/auth/*` is mounted as a raw Fastify route that calls
> `reply.hijack()`. Intentional 4xx responses retain Better Auth's native JSON shape
> (`{ message, code }`). Resolved or thrown 5xx failures are intercepted before the Node response is
> written and replaced with generic Problem Details; adapter/DB messages are never returned.

### Naming conventions

| Surface      | Style      | Example                          |
| ------------ | ---------- | -------------------------------- |
| JSON keys    | camelCase  | `requestId`, `endingAfter`       |
| Error `code` | snake_case | `validation_failed`, `not_found` |
| HTTP headers | kebab-case | `X-Request-Id`, `Content-Type`   |

### Decorators

Controllers wire the contract through three decorators from
`@nestjs-fastify-nx/contracts`:

- `@ApiCommonErrors({ auth, forbidden, notFound, conflict, validation, unsupportedMediaType, payloadTooLarge })`
  — emits `application/problem+json` Swagger responses for the selected codes.
- `@ApiPaginatedResponse(ItemDto)` — composes `ListResponseDto` over the item
  schema via OpenAPI `allOf`.
- `ProblemDetailsValidationPipe` (global, see `apps/api/src/bootstrap/configure-http-app.ts`) — maps
  `class-validator` failures to the flat `errors[]` shape.

## Eventing

Domain events are durable. The outbox is a transfer point, not a queue: read
[What the outbox is for](./code-standards.md#what-the-outbox-is-for). The outbox table `outbox_events` holds every event, and the
`OutboxRelayService` in the scheduler delivers them at least once.

1. A write produces an outbox row **in the same transaction** as the state change. There are two
   producer paths:
   - A Postgres trigger writes the row for tables that Better Auth writes (for example
     `users.registered` when a user row is inserted).
   - A command handler calls `OutboxPublisher.publishAll()` inside `prisma.transaction()`.
2. The relay claims pending rows and rebuilds each event as a plain `DomainEvent`.
3. The relay publishes the event through `EventBusService` to the listeners in its process.
4. A listener with a durable side effect (email) enqueues a **BullMQ job**
   with a deterministic job id.
5. The **worker** process consumes the job and runs the side effect.

The upload context does not use the outbox to start a file scan. The confirm command and a scheduled
command add the verification job through a dispatcher.

Either the state change and the outbox row commit together, or both roll back.
`EVENT_PUBLISHER_DRIVER=outbox` is mandatory in production for the api and the scheduler: env
validation refuses to boot without it. The `inprocess` driver publishes directly to in-process
listeners. Use it only in local development and tests, because it loses events on a crash or a
rollback.

```mermaid
flowchart LR
    A["Domain mutation"] --> PG[("Postgres<br/>aggregate row")]
    PG -- "trigger or publishAll · same tx" --> OB[("outbox_events")]
    OB --> RL["OutboxRelayService<br/>(scheduler · claims + publishes)"]
    RL --> EB["EventBusService"]
    EB --> L["Listeners"]
    L --> Q["BullMQ durable job"]
    Q --> W["worker process"]
    W --> S1["send email"]
    UP["Upload commands"] --> Q
    W --> S2["verify upload"]

    classDef store fill:#7c2d12,stroke:#9a3412,color:#fff;
    classDef proc fill:#065f46,stroke:#047857,color:#fff;
    class PG,OB store;
    class W,RL proc;
```

## Spec export & API codegen

`apps/api/src/common/swagger/codegen-app.module.ts` is an HTTP-only variant of
`AppModule` used by `export-spec.ts`. It deliberately drops Socket.io, GraphQL,
Sentry, and metrics to avoid opening Redis sockets and side-effect listeners
during spec generation. When you add a feature module to `AppModule`, mirror
the change in `CodegenAppModule` so the exported OpenAPI spec stays complete.

The codegen pipeline:

```
pnpm codegen:full
  → boots CodegenAppModule
  → SwaggerModule.createDocument writes OpenAPI JSON
  → orval consumes the spec
  → emits typed REST client into libs/api-client
```

## Connection Pooling

The app does not require a pooler. The default is a direct connection to Postgres. For the
pooler options (single pgbouncer, HA pgbouncer, managed pooler), the sizing formula and the
transaction-mode rules, read [Deployment → Connection Pooling](./deployment.md#connection-pooling).

## Database Topology — Write/Read Split

`PrismaService` maintains two separate `PrismaClient` instances:

```text
PrismaService
  ├── db      (write client) ── DATABASE_URL           ── primary / pgbouncer nestjs_db
  └── dbRead  (read client)  ── DATABASE_REPLICA_URL   ── replica / pgbouncer nestjs_db_read
                                (aliases to db when DATABASE_REPLICA_URL is unset)
```

```mermaid
flowchart TD
    subgraph PS["PrismaService"]
        db["db · write client"]
        dbRead["dbRead · read client"]
    end

    P[("Primary<br/>DATABASE_URL")]
    R[("Replica<br/>DATABASE_REPLICA_URL")]

    db --> P
    dbRead --> R
    dbRead -. "aliases to db when replica unset" .-> P

    BA["Better Auth (read-after-write)"] --> db
    OR["Outbox relay (tx)"] --> db
    CH["Command handlers (tx)"] --> db
    FW["findById<br/>read-your-writes"] --> db
    FA["findAllCursor (member list)"] --> dbRead

    classDef primary fill:#1e3a8a,stroke:#1e40af,color:#fff;
    classDef replica fill:#065f46,stroke:#047857,color:#fff;
    class P primary;
    class R replica;
```

### What always uses `db` (primary)

| Consumer                                    | Reason                                                                                                                                                                                                  |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Better Auth (`prismaAdapter`)               | `getSession` does a read immediately after sign-in — replication lag would produce a 401. Both reads and writes must stay on the same primary connection.                                               |
| Outbox relay (`OutboxRelayService`)         | The claim transaction (`FOR UPDATE SKIP LOCKED`) and the mark-processed write must see the latest rows.                                                                                                 |
| Command handlers (`prisma.transaction(fn)`) | Aggregate write + outbox row must commit atomically on the primary.                                                                                                                                     |
| `PrismaUserRepository.findById`             | Serves `/users/me` immediately after sign-up — routing to a replica would surface a 404 on any non-zero replication lag. Point-lookup cost on primary is negligible vs. the read-your-writes guarantee. |
| `PrismaSessionRepository.findAllCursor`     | A caller who revoked a session must not see it again as live.                                                                                                                                           |
| `PrismaApiKeyRepository.findAllCursor`      | A revoked key must not show as live.                                                                                                                                                                    |
| `PrismaInvitationRepository.findAllCursor`  | A canceled invitation must not show as pending.                                                                                                                                                         |
| `PrismaNotificationRepository.countUnread`  | The badge must not count a notification that the caller marked as read.                                                                                                                                 |

### What uses `dbRead` (replica, or the primary if no replica is configured)

A configured replica that does not answer has no fallback: the lists in this table answer `503` until
it is back. To restore them, remove `DATABASE_REPLICA_URL` and restart the api.

| Consumer                                         | Notes                                                                                            |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------ |
| `PrismaMemberRepository.findAllCursor`           | Member list. A result that is some milliseconds old is acceptable.                               |
| `PrismaOrganizationRoleRepository.findAllCursor` | Role list.                                                                                       |
| `PrismaTeamRepository.findAllCursor`             | Team list.                                                                                       |
| `PrismaFeatureFlagRepository.findAllCursor`      | Flag list. `GET /feature-flags/evaluate` reads the primary.                                      |
| `PrismaAuditLogRepository.findAllCursor`         | Audit list.                                                                                      |
| `PrismaNotificationRepository.findAllCursor`     | Notification list. The unread count reads the primary.                                           |
| `PrismaTermRepository`                           | Published terms, the latest version, and the acceptances of the caller. Drafts read the primary. |

### Read-your-writes pattern

Single-row PK/UK lookups (`findById`) stay on the primary so a
caller reading immediately after a write on the same request always observes
the latest row. List/aggregate queries (`findAllCursor`) ride the replica, unless they
show the result of a revocation (see the table of the primary). When
introducing a new finder, ask "could a request write then read this row in the
same handler?" — if yes, use `writeTarget()`; if no, `readTarget()`.

Repositories resolve their client through `PrismaService.writeTarget()` /
`readTarget()`, never the raw `db` / `dbRead` clients: only the accessors honor
an ambient interactive transaction, so a direct client would silently lose
outbox atomicity (see `docs/code-standards.md` → Read Replica Routing).

### Zero-overhead single-node default

When `DATABASE_REPLICA_URL` is not set, `dbRead` is the same object reference as
`db` — no second connection pool is created, no behaviour changes. Setting the
variable is the only action needed to enable replica routing.

### Health monitoring

`PrismaReplicationLagHealthIndicator` is wired into `/health/dependencies` (a
deep check for dashboards/alerting — **not** the readiness probe, so a replica-lag
spike can't flip every pod out of the load balancer at once). When
`DATABASE_REPLICA_URL` is set it queries `pg_last_xact_replay_timestamp()` on
the replica and reports:

- `lag_seconds` in the response body. The value is 0 when the WAL receiver is connected and the
  replica has replayed all WAL that it received.
- 503 if lag > 30 s, replica is unreachable, or the node is no longer in
  recovery (e.g. after a failover promotion).
