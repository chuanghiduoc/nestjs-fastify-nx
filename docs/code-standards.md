# Code Standards

This document is the authority for the code in this repository.

**If existing code and this document disagree, this document is correct.** Do not copy the code. If the correction is small, make it in the same change. If it is not small, add the location to [Known violations](#known-violations).

## Architecture Rules

A context is a folder in `libs/modules/src/`. The rules come from external sources, not from the existing code.

| #   | Rule                                                                                                                                     | Source                                                                                                                                        | Check                                                                  |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| 1   | A context publishes a small API: its barrel and its `contract/`. All other files are private. A repository is always private.            | [NestJS](https://docs.nestjs.com/modules), [Spring Modulith](https://docs.spring.io/spring-modulith/reference/fundamentals.html)              | `libs-groups/no-cross-context-imports`, `no-restricted-syntax`         |
| 2   | A dependency between two contexts is declared. The dependencies contain no cycle.                                                        | [Spring Modulith](https://docs.spring.io/spring-modulith/reference/fundamentals.html)                                                         | `CONTRACT_EDGES` and its spec                                          |
| 3   | A context does not read or write a table that another context owns.                                                                      | [modular-monolith-with-ddd](https://github.com/kgrzybek/modular-monolith-with-ddd)                                                            | `libs-groups/prisma-table-ownership`                                   |
| 4   | Contexts communicate through domain events. If the caller needs the result immediately, it calls a port in the `contract/` of the owner. | Decision of this project. The source of rule 3 permits events only. That is too strict while the contexts share one process and one database. | `CONTRACT_EDGES`                                                       |
| 5   | An event goes to the outbox in the same transaction as the state change. Each listener is idempotent.                                    | [Transactional outbox](https://microservices.io/patterns/data/transactional-outbox.html)                                                      | Integration specs and review                                           |
| 6   | A business rule stays in the context that owns its data. `libs/infra` holds adapters only.                                               | Hexagonal Architecture                                                                                                                        | Review. A grant for `infra/*` shows where to look                      |
| 7   | An exception has a name, a reason and a test.                                                                                            | Decision of this project                                                                                                                      | `TABLE_GRANTS` holds the name and the reason. Review confirms the test |

### How two contexts communicate

| Need                                                  | Use                                                      |
| ----------------------------------------------------- | -------------------------------------------------------- |
| B reacts after A completes its work                   | A domain event                                           |
| A needs data or a decision from B during its own work | A port in the `contract/` of B, with a declared edge     |
| One endpoint shows data from A and B                  | `libs/composition`                                       |
| A and B need each other                               | A port in one direction, a domain event in the other     |
| Better Auth needs a business decision                 | An interface in `infra/auth` that the context implements |
| Every context needs a technical capability            | A port in `libs/core` with an adapter in `libs/infra`    |

```typescript
// DO: a composition controller imports context barrels and dispatches through the buses
import { ListUsersCursorQuery } from '@nestjs-fastify-nx/modules/users';

// DO: a context imports the contract of another context along a declared edge
import { organizationMemberAddedPayloadSchema } from '@nestjs-fastify-nx/modules/organizations/contract';

// DON'T: a context imports the barrel or a file of another context
// libs/modules/src/users/… → @nestjs-fastify-nx/modules/audit-log
```

If lint rejects an import or a table access, change the design. Never relax the rule. For the full dependency matrix, read [architecture.md → Module Boundary Rules](./architecture.md#module-boundary-rules).

### Accepted exceptions

- **Identity adapters read context tables.** `BetterAuthGuard`, `ApiKeyGuard` and `PostgresPbacAdapter` run on each request and resolve the caller. They hold no business rule. Each access has a grant.
- **A trigger on `members` revokes API keys.** When the last member leaves, `members_owner_retained` cancels the pending invitations and revokes the API keys in the same transaction. With an event, a key stays valid until the relay delivers the event.
- **`apps/scheduler` purges tables of many contexts.** Retention is an operations task. Each table has a grant.

### Known violations

Do not copy these locations. Remove the row when you correct the code.

| Location                                                                                                                                          | Rule | Correction                                                                     |
| ------------------------------------------------------------------------------------------------------------------------------------------------- | ---- | ------------------------------------------------------------------------------ |
| `organization-role-policy.ts`, `organization-request-guard.ts`, `member-role-guard.ts`, `organization-ownership.ts` in `libs/infra/src/auth/lib/` | 6    | Move the policy to `modules/organizations` behind an interface of `infra/auth` |
| `holdIssuerMembership` in `modules/api-keys` locks a row of `members`                                                                             | 3    | Call a port in the `contract/` of `organizations`                              |
| `findUserIdentity` in `modules/organizations` reads `users`                                                                                       | 3    | Call a port in the `contract/` of `users`                                      |
| `findAllCursor` in `modules/users` filters by `members`                                                                                           | 3    | Decide which context owns the list of members                                  |

## Logging

**Use nestjs-pino exclusively** via dependency injection. Never use `console.log`, `console.error`, or `console.warn` in application code. Exceptions: one-shot CLI scripts in `apps/migration/` and Webpack/build-time scripts where the NestJS DI container is not available.

```typescript
// DO
constructor(private readonly logger: PinoLogger) {}
this.logger.info('User signed up', { userId: user.id });

// DON'T
console.log('User signed up');
```

Pino logs are structured JSON, correlated with `X-Request-Id`, and automatically included in Sentry events and OpenTelemetry traces.

## Error Handling

Read [error-handling.md](./error-handling.md) for the full rules: which `kind` to throw, which
status the client gets, the `ERROR_CODES` catalog, and the masking of every `5xx`.

The short version:

- Throw `DomainException` from `@nestjs-fastify-nx/core` and pick a `kind`, never a status.
- Do not hand-roll a validation error: `ProblemDetailsValidationPipe` owns `422` for DTO failures.
- Translate expected database conditions (for example Prisma `P2002`) at the repository or
  application boundary. The global exception filter is only the last line of defence.
- Never make a client response more verbose to help debugging. Use structured logs and Sentry
  with the `requestId`.

### Input Validation

Use `class-validator` decorators on DTOs. The global `ProblemDetailsValidationPipe` automatically
converts validation failures to RFC 9457 Problem Details with a flat `errors[]` array. It never
echoes the rejected value; `path`, `rule`, and safe constraint metadata are sufficient for clients.

```typescript
export class CreateUserDto {
  @IsEmail()
  email: string;

  @MinLength(8)
  password: string;
}
```

**Never** hand-roll error responses — the global filter owns the shape.

## DTOs

**Application and presentation DTOs are separate, deliberately.** An application DTO is the transport
type a handler returns; a presentation DTO is the HTTP shape. Reusing one for both is what makes the
application layer import `@nestjs/swagger`, and the layering is gone the moment it does — a handler
must stay callable from REST, GraphQL, or a queue consumer without dragging HTTP along.

```typescript
// libs/modules/src/users/application/dto/user-list-item.dto.ts
// Pure TS. No @nestjs/swagger, no class-validator — nothing framework-shaped.
export interface UserListItemDto {
  id: string;
  email: string;
  role: string;
}

// libs/modules/src/users/presentation/dto/auth-response.dto.ts
// Swagger decorators live under presentation/ — this DTO and the controller.
export class UserListItemResponseDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  email!: string;

  @ApiProperty()
  role!: string;
}
```

The duplication is the point: it buys the boundary. **Placement rule:**
`class-validator` belongs only in DTO files; `@nestjs/swagger` only in
presentation DTOs and controllers (`<ctx>.dto.ts` / `<ctx>.controller.ts` in a
leaf, `presentation/**` in an engine). Operation files and ports stay
framework-agnostic. Sensitive columns are kept out of responses by
projecting into a purpose-built DTO that simply never declares them — not by `@Exclude`.

**Re-export from module barrel only what is public.** Keep domain entities and repositories private. Command/query **handlers stay private** — they are registered with the global `CommandBus`/`QueryBus` by `CqrsModule.forRoot()`'s explorer and are never injected directly. Export the **command/query classes + their result types** so composition libs and cross-cutting resolvers can dispatch `commandBus.execute(new SomeCommand(...))` / `queryBus.execute(new SomeQuery(...))`. Queries/commands extend `Query<TResult>`/`Command<TResult>` so `execute()` infers the return type.

```typescript
// libs/modules/src/users/index.ts
export { UsersModule } from './users.module';
export type { UserListItemDto } from './application/dto/user-list-item.dto';
// Query class + result type — consumers dispatch via QueryBus, no handler injection.
export {
  GetUserProfileQuery,
  type UserProfileResult,
} from './application/queries/get-user-profile';

// Don't export: User (entity), UserRepository, GetUserProfileHandler (handlers are
// found by the CqrsModule explorer, so they never need to leave the module).
```

## Testing

**Ratio: integration > e2e > unit.**

- **Integration**: test repositories and business logic against real Postgres (Testcontainers). This is the primary test type.
- **E2E**: test the full HTTP stack with `createTestApp()` in `apps/api/e2e/`.
- **Unit**: test pure logic (utilities, value objects, entities) without I/O.

**Never mock the database.** `@nestjs-fastify-nx/testing` gives each integration spec a migrated database and a cleaner. This is the shape of `prisma-api-key.repository.integration.spec.ts`:

```typescript
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest';
import { createMigratedTestDatabase, DatabaseCleaner } from '@nestjs-fastify-nx/testing';
import type { TestDatabase } from '@nestjs-fastify-nx/testing';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import { PrismaApiKeyRepository } from './prisma-api-key.repository';

describe('PrismaApiKeyRepository (integration)', () => {
  let database: TestDatabase;
  let prisma: PrismaService;
  let repository: PrismaApiKeyRepository;
  let cleaner: DatabaseCleaner;

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    process.env['DATABASE_URL'] = database.url;
    prisma = new PrismaService();
    await prisma.onModuleInit();
    repository = new PrismaApiKeyRepository(prisma);
    cleaner = new DatabaseCleaner(prisma.db);
  }, 90_000);

  afterAll(async () => {
    await prisma?.onApplicationShutdown();
    await database?.drop();
  });

  beforeEach(async () => {
    await cleaner.truncateAll();
  });

  it('persists only the digest of an issued key', async () => {
    // arrange rows with prisma.db, act through repository, assert on real rows
  });
});
```

## Conventions

| Convention     | Style       | Example                           |
| -------------- | ----------- | --------------------------------- |
| File names     | kebab-case  | `create-user.ts`                  |
| Class names    | PascalCase  | `CreateUserHandler`               |
| Function names | camelCase   | `publishUserRegistered()`         |
| JSON keys      | camelCase   | `{ userId: '...', email: '...' }` |
| Error `code`   | snake_case  | `duplicate_email`, `not_found`    |
| HTTP headers   | kebab-case  | `X-Request-Id`, `Content-Type`    |
| Env vars       | UPPER_SNAKE | `AUTH_RATE_LIMIT_MAX`             |

## Comments

**Zero comments in new code.** Not "few" — zero, including JSDoc and `TODO`. Meaning is carried by naming, small functions, explicit types, and tests. A decision that cannot be expressed that way goes in the relevant guide under `docs/`. Pre-existing comments stay; never run a comment-stripping sweep as a side effect.

## Email Job Idempotency

`EmailNotificationProcessor` records successful sends in Redis by `job.id` for 30 days and reuses a deterministic SMTP `Message-ID`. Normal BullMQ redelivery after a completed attempt is therefore suppressed. Raw SMTP is still an at-least-once boundary: a worker crash after the SMTP server accepts a message but before Redis records success can redeliver it. The stable `Message-ID` lets providers and mail clients deduplicate that rare case.

**Consequence for jobId design:** every email job whose `jobId` is reused within 30 days will be silently deduplicated. This is correct for stalled-recovery (same logical send), but wrong if the intent is a genuine re-send triggered by the user.

Rules for producers that call `queue.add('email-notification', payload, { jobId: '...' })`:

- **Single-fire flows** (welcome email, password-reset, verification): use `${purpose}__${event.eventId}` — the outbox eventId is unique per event, so no dedup window applies across separate sends.
- **Resendable flows** (manual "resend verification", ops retrigger): include a timestamp or nonce — e.g. `${templateId}__${to}__${Date.now()}` — so each user-initiated resend produces a distinct jobId and bypasses the SETNX guard.
- **Anti-pattern** (will silently drop resends within 30 days): `${userId}__${type}` with no timestamp. If a user requests two verification emails within that window only the first will be delivered.

## HTTP Idempotency & Request Timeout

Two cross-cutting resilience layers wrap every HTTP request.

**Idempotency-Key (Stripe pattern)** — `register-idempotency.ts` returns a global Nest
interceptor for authenticated mutating `/api/v1/*` requests. Acquisition and replay run
after authentication and authorization guards on every request, including retries.
A Fastify `onSend` hook, registered before `@fastify/compress`, captures the final status
and uncompressed serialized body for exact replay.

- First request wins an atomic `SET NX` lock (Redis cache DB 5), runs, and its 2xx
  response is stored and replayed byte-for-byte on retries (`Idempotent-Replayed: true`).
- Concurrent duplicate → `409 idempotency_key_conflict`; key reused with a different
  body (fingerprint = `method + url + body`) → `422 idempotency_key_mismatch`; malformed
  key → `400 idempotency_key_invalid`.
- A response that holds a one-time secret (`POST /api/v1/api-keys`) is not stored. A retry after a
  success gets `409 idempotency_key_consumed` until the record expires.
- `POST /api/v1/upload/presign` ignores the key. Its response expires before the record does, so
  each request returns a new policy.
- Scope: the store key hashes verified session ID + user ID + active organization, or
  verified API-key ID + organization, together with the client key. Raw credentials and
  IP addresses never select the cache scope. Anonymous writes bypass idempotency.
- **Fail-open** on a Redis error (mirrors the throttler). A **4xx** releases the lock so the
  client may retry — it was rejected before the handler could commit anything. A **5xx keeps
  the record pending until its TTL**, so a retry gets `409` instead: a 500 says nothing about
  whether the mutation committed (a post-commit step, an in-process listener, or the response
  mapping can throw after the write landed), and releasing the lock would invite the retry that
  duplicates it. A `504` is the most visible case of the same uncertainty, not a special one.
- **Invariant:** `IDEMPOTENCY_LOCK_TTL_SECONDS * 1000 > HTTP_REQUEST_TIMEOUT_MS` (validated
  on boot) so a finishing request always still owns its lock — preventing a lock-steal.
- Switching active organizations selects a separate verified cache scope; responses from
  the previous organization are never replayed into the new one.

> **Do not use `Idempotency-Key` to deduplicate payments or webhooks.** The keys are in
> `redis-cache`, which has no persistent volume, and the layer fails open. A Redis restart or
> outage lets the same request run twice. An anonymous webhook bypasses the layer fully.
> Store the event id of the provider in a PostgreSQL column with a `UNIQUE` constraint. Insert
> that row in the same transaction as the business write.

**Request timeout** — a global `TimeoutInterceptor` (`HTTP_REQUEST_TIMEOUT_MS`, default
30s) aborts a handler that runs too long with `504 request_timeout`. WebSocket handlers
are exempt. Node cannot cancel the orphaned promise, so background work still completes;
the client just stops waiting and the socket is freed. Auth routes (`reply.hijack()`)
bypass the Nest pipeline and are unaffected.

## Read Replica Routing

Repositories resolve their client through the transaction-aware accessors on
`PrismaService`: `writeTarget()` (primary, or the ambient transaction when one is
open) and `readTarget()` (replica when configured, otherwise the primary). Never
call `prisma.db` / `prisma.dbRead` directly from a repository — a direct client
bypasses the AsyncLocalStorage transaction and silently loses outbox atomicity.

**Rules:**

- List/aggregate reads **SHOULD** use `readTarget()`; they tolerate the typical
  10–50 ms replication lag.
- Single-row PK/UK lookups that a request may read immediately after its own
  write **MUST** use `writeTarget()` — replica lag would surface as 404.
- `exists`-style pre-checks before a write may use `readTarget()`: a
  false-negative on lag is safe because the unique constraint enforces
  correctness at write time.
- Better Auth, the outbox relay, and interactive transactions are permanently
  bound to the primary.

## Production Quality

- No half-finished code on main
- No `TODO` comments (new code has zero comments, see [Comments](#comments))
- No temporary solutions or hacks
- All code paths tested (including error paths)
- All breaking changes documented in `CHANGELOG.md`
