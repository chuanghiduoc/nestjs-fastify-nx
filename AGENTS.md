# Project: nestjs-fastify-nx

> This file is the single source of agent instructions. `CLAUDE.md` only imports it with `@AGENTS.md`. Edit this file, not `CLAUDE.md`.

Production-grade NestJS + Fastify + Nx monorepo. DDD/CQRS, Better Auth (cookie sessions), GraphQL (Mercurius), Socket.io, BullMQ, OpenTelemetry, Sentry. Four runnable apps: `api`, `worker`, `scheduler`, `migration`.

**Read `docs/contributor-gotchas.md` before you change dependencies, `main.ts`, the outbox, metrics, or auth rate-limiting.** It holds the failure modes that are easy to cause and hard to see in a review.

## Language

Reply to the maintainer in **Vietnamese**. Code, identifiers, commit messages, and committed documentation stay in English.

## Nx

- Run tasks through `nx` with the package manager: `pnpm nx run`, `pnpm nx run-many`, `pnpm nx affected`. Do not call the underlying tool directly.
- Never guess a CLI flag. Use `--help` or the Nx MCP server (`nx_docs`) for unfamiliar flags, migrations and plugin configuration.
- For the best practices of a plugin, read `node_modules/@nx/<plugin>/PLUGIN.md` if it exists.

## Stack

Three things that are **not** what you would guess:

- Auth is **Better Auth cookie sessions, not JWT**. Cookie `better-auth.session_token`, mounted at `/api/auth/*`. Never reintroduce refresh-token, access-token or JWT-blacklist plumbing.
- The test runner is **Vitest, not Jest**.
- Builds do **no type-checking** (swc). Type errors show only in the `typecheck` target. **A type-only import MUST use `import type`**: a value import of an interface used as an `@Inject` param type leaks into `design:paramtypes`, and webpack warns `export 'X' was not found`. Class imports stay value imports.

## Architecture & boundaries

**`docs/code-standards.md` is the authority, not the existing code.** If the two disagree, follow the standard. A rule has no exception: ESLint ignores inline disables, and an exempt list is not a correction. Read its "Forbidden" and "Common pitfalls" tables before you write code.

**The architecture is a closed map.** ESLint refuses each file, folder and npm package that no map declares (`architecture/known-file`, `boundaries/dependencies`). The maps are in `tools/generators/src/eslint-rules/`: `file-kinds.map.mjs` holds the kinds of file and their imports, `architecture-rules.mjs` the convention rules.

- If lint refuses new code, first move it to a kind that exists: an external service goes behind a port with an adapter in `infrastructure/`.
- If the project needs a new folder or package, declare it in `project.map.mjs`, and tell the maintainer about the entry.
- A project that started from this boilerplate puts all its own data in `project.map.mjs` and does not edit the other rule files. Read `docs/forking.md`.

**Boundaries are sacred.** If lint fails on `@nx/enforce-module-boundaries` or `libs-groups/no-cross-context-imports`, fix the architecture. Never relax the rule and never add a cross-module import. The first rule checks the Nx tags (matrix: `docs/architecture.md`, Module Boundary Rules). The second checks the folders inside `libs/modules` and `libs/infra`, which are one Nx project each.

- **Contexts** (`libs/modules/src/<ctx>/`): a context never imports `@nestjs-fastify-nx/modules/<other>`. Apps and composition import only the barrel. A deeper path is an error everywhere, except `<ctx>/contract`.
- **`contract/`** holds the event payload schemas of a context and the ports that other contexts call. Another context may import it only along an edge in `CONTRACT_EDGES` (`context-edges.map.mjs`, or `contractEdges` in `project.map.mjs`). The edges stay acyclic. A contract file imports only `zod`, `@nestjs-fastify-nx/shared` and its own folder.
- **Tables**: `libs-groups/prisma-table-ownership` gives every Prisma model one owner (`table-ownership.map.mjs`). **Only the owner writes a table; no grant can permit a write.** `TABLE_GRANTS` declares a read of a table of another owner, with a reason and its spec. Add one only for a guard that resolves the caller, or for one SQL statement that must join, filter or sort across two tables. Otherwise use a port or an event.
- **Infra** (`libs/infra/src/<folder>/`): import `@nestjs-fastify-nx/infra/<folder>`, never a deeper path, except `authorization/testing`, and `auth/testing` in specs. Sibling folders import only along `auth → database, i18n`, `authorization → auth, database`, `messaging → database`.
- **Composition** libs only wire routes and call CQRS handlers of several modules. Lint refuses `domain/`, `application/` and the database there. Logic belongs in the owning module.
- **The scheduler holds no rule.** A cron method keeps the schedule, runs through `LeaderJobRunner` and dispatches a command of the context that owns the data.
- **Tests**: the rules do not apply to `*.spec.ts` and `e2e/**`. In `testing/**`, a file can have any name and import any npm package, but the Nx tags, the context edges and the table owners still apply. An `in-memory-*` file outside `testing/` obeys all the rules.

## Modules

Read `docs/domain-module-anatomy.md` before you create, promote, or restructure a context. A new context starts as a flat leaf. Promote it to engine only when invariants or the listener count force it.

### Create a module with the generator

**Always create a context with `pnpm gen:module <name>`, and an orchestrator with `pnpm gen:composition <name>`.** Do not create the folder by hand or copy another context: you would miss the permission file (`libs/shared/src/lib/permission-catalog/<name>.ts`) or the `@RequirePermission()` guards.

After `gen:module`, complete these steps in the same change. Details: `docs/creating-a-module.md`.

1. Add the model to `prisma/contract.prisma`, then run `pnpm db:fold-init`. A model with an `organizationId` column needs `@@rls` and two `policy_all` blocks in the same file: tenant isolation and system access.
2. Add the owner of the model to `tableOwners` in `project.map.mjs`. In the boilerplate itself, use `TABLE_OWNERS` in `table-ownership.map.mjs`.
3. Import the module in `apps/api/src/app/app.module.ts` and in `apps/api/src/common/swagger/codegen-app.module.ts`. Then run `pnpm codegen:full`.
4. Replace the example fields and operations with the real ones. Give the permissions to the roles that need them.

If the generated code breaks a rule, correct the template in `tools/generators/src/generators/module/`, not only the copy. Remove a context with `pnpm rm:module <name>`, and a composition project with `pnpm rm:project composition-<name>`.

### Rules that bite

- **DTO names are singular**: `<ctx>.dto.ts` (leaf) or `presentation/dto/<name>.dto.ts` (engine). `class-validator` belongs only in DTO files, `@nestjs/swagger` only in presentation DTOs and controllers.
- **Application result types are pure TypeScript**: in the operation file (leaf), or in `application/dto/` when several engine operations share them. Never reuse a presentation DTO as an application type.
- **CQRS**: never inject a handler, dispatch through `CommandBus`/`QueryBus`. Commands and queries extend `Command<T>`/`Query<T>`. The barrel exports them and their result types, **not** the handlers.
- **Domain events flow through the outbox**, never the in-memory `@nestjs/cqrs` EventBus, and never `eventEmitter.emit()` / `queue.add()` from a command handler: those are lost on rollback. **The outbox is not a queue**: a listener only writes a row of its context or adds a BullMQ job. Read "What the outbox is for" in `docs/code-standards.md` before you add an event, a queue or a broker.

### Where a port lives

| Port                                                                    | Location                                                                                                                                            |
| ----------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Repository port that only its context uses                              | `<ctx>-repository.port.ts` (leaf) or `domain/ports/<name>.port.ts` (engine)                                                                         |
| Outbound capability with no domain meaning (queue dispatcher, mailer)   | `<name>.dispatcher.ts`, flat (leaf) or in `application/ports/` (engine)                                                                             |
| Port that another context calls                                         | `contract/<name>.ts` of the owning context, which implements it. Its types use only primitives and `@nestjs-fastify-nx/shared` types                |
| External provider with more than one adapter (carrier, payment)         | The owning context: the port in `application/ports/`, the real adapters and a fake in `infrastructure/`. In `contract/` if another context calls it |
| Technical capability that every context calls (`AUTHORIZATION_PORT`)    | `libs/core`, with the adapter in `libs/infra`                                                                                                       |
| Registry that contexts add entries to and one context reads at run time | A generic interface in `libs/core`                                                                                                                  |

- If the name of a port contains a business noun (customer, order, a platform name), the port does not go in `libs/core`.
- If two contexts need each other, one direction is a port and the other direction is a domain event.
- A consumer defines its own port with an adapter that calls the `contract/` of the owner only when it needs a different model.

## Common workflows

```bash
./scripts/gen-env.sh && pnpm install    # bootstrap; ./scripts/doctor.sh to verify prerequisites
./scripts/build-dev.sh                  # build + boot full dev stack
./scripts/dev.sh [app]                  # hot reload: infra in Docker, app on host

pnpm gate                               # workspace checks, format, lint, typecheck, test, build (affected)
pnpm nx test modules -- <suite>.integration          # one behaviour suite; Docker is necessary
VITEST_LANE=all pnpm nx test modules -- src/<ctx>/   # all specs of one context; Docker is necessary
pnpm nx run api:e2e                     # Testcontainers; TESTCONTAINERS_REUSE=true to persist

pnpm db:fold-init                       # rebuild init from prisma/contract.prisma
pnpm codegen:full                       # OpenAPI spec → orval → libs/api-client
pnpm gen:module <name> | gen:composition | gen:lib | gen:app | rm:module | rm:project
```

**A new _package_ (`gen:lib`, `gen:composition`) needs `pnpm install` before it resolves.** There are no `tsconfig` `paths`: `@nestjs-fastify-nx/*` resolves through pnpm workspace links. A new context (`gen:module`) needs no install. `nx sync` maintains only tsconfig references, not the dependencies in `package.json`.

**The boilerplate keeps one migration: `20260501T0000_init`.**

- Change `prisma/contract.prisma`, and run `pnpm db:fold-init`. Do not edit `migration.ts`, `migration.json`, `ops.json` or the snapshot. SQL that the contract cannot express (triggers, partitions, functions) goes in `init.sql` in the same folder.
- `pnpm check:workspace` refuses a second migration until a project adds the first one to `frozenMigrations`.
- A database that ran an earlier `init` must be created again, which deletes its data. Ask the maintainer first.
- **Never run `prisma db update`**: it deletes the partitions of `audit_logs`.
- Before production, a project stops the fold: read "Database Migrations" in `docs/deployment.md`.

## Conventions agents must respect

1. **Production quality only.** No half-finished code, no TODOs in main.
2. **Zero comments in new code**, including JSDoc and TODO. Naming, small functions, explicit types and tests carry the meaning. Anything else goes in a guide under `docs/`. Pre-existing comments stay: never strip them as a side effect.
3. **Write a test only when it can find a fault that matters.** Read "When to write a test" in `docs/code-standards.md`. This rule has priority over a skill that asks for a test for each change.
   - Write one for: money or access, a business rule with branches, concurrency or idempotency, SQL that has logic, a read in `TABLE_GRANTS`, a bug in behaviour.
   - Do not write one for CRUD without a rule, wiring (a controller, resolver or module that only forwards), a standard DTO, configuration or a refactor. Never write one only for coverage, never add a coverage threshold, and do not add a test step to each task of a plan.
   - One behaviour suite per context: `<ctx>.integration.spec.ts` with `createModuleHarness()` (`libs/testing`) and real PostgreSQL. Lint refuses a mock of a project file, a fake repository and a cast to a repository port in `libs/modules`. A unit spec is only for a pure rule. e2e is only for a flow across contexts.
   - Two suites already check the row-level security policy of each table and the authentication and id validation of each route. Do not repeat them.
   - After a test for a rule about money or access, break the rule and make sure that the test fails.
4. **e2e lives at `apps/api/e2e/`**, never `apps/api/test/`. Use `createTestApp()`.
5. **Conventional Commits** (lefthook + commitlint): `feat|fix|chore|test|docs|refactor|ci|perf|build|revert|style`, subject lowercase, ≤100 chars.
6. **Validation is declarative**: pipes and decorators, not hand-rolled `if` or regex.
   - An id path param MUST be `@Param('id', new ParseUUIDPipe({ version: '7' }))`.
   - Read the caller with `@CurrentUser() user: AuthenticatedSession` from `@nestjs-fastify-nx/infra/auth`, never `@Req()` and never a copy of that decorator.
   - Reserve `if`/`else` for authorization logic that no decorator can express.
7. **Run `pnpm gate` one time before you push**, not for each commit. Changes under `apps/api/` also need `pnpm nx run api:e2e`. The base branch is `defaultBase` in `nx.json` (`origin/main`). Do not use `main`, or `affected` silently returns nothing.
8. **Authorization has two axes that must not be mixed.** `User.role` + `@Roles()` is the _provider's own staff_, for back-office surfaces only. Every tenant-facing endpoint uses `@RequirePermission()`. `@Roles('ADMIN')` on a tenant endpoint locks out the org owner **and** exposes other tenants. Lint refuses a route without `@RequirePermission()`, `@Roles()`, `@Public()` or `@AnySignedInCaller()`; use the last one only when the operation itself decides. Two engines must stay in step: read `docs/contributor-gotchas.md`.

### API contract (fixed)

A 2xx returns the resource **directly**, no `{ data, meta }` envelope. Lists return `ListResponseDto<T>` via `@ApiPaginatedResponse`. Errors are **RFC 9457 Problem Details** from the global filter; never hand-roll an error body. camelCase JSON keys, snake_case `code` values from `ERROR_CODES`, kebab-case headers.

**Throw `DomainException` and pick a `kind`, never a status**: the same handlers run under REST, GraphQL and the scheduler. Never `extends HttpException` in `libs/core`, a domain entity, or an application handler.

| `kind`        | Status | Throw when                                                        |
| ------------- | ------ | ----------------------------------------------------------------- |
| `malformed`   | 400    | Input could not be parsed at all                                  |
| `validation`  | 422    | Parsed but broke a fixable rule — the default                     |
| `not_found`   | 404    | Absent, or the caller must not learn it exists                    |
| `conflict`    | 409    | Duplicate key, stale version, work in flight                      |
| `forbidden`   | 403    | Authenticated but not permitted                                   |
| `unavailable` | 503    | A downstream dependency is unreachable; always `permanent: false` |

`permanent` defaults to **true**: the outbox then parks the row instead of retrying. Set it to `false` only for a conflict that a later attempt could win.

- **Pagination**: cursor is the default (`?limit=&startingAfter=`). Offset is allowed only for true jump-to-page UX; document why on the controller. The cursor MUST be `base64url(${sortField.toISOString()}:${id})`, never the bare id.
- **`totalCount`**: omit it when `COUNT(*)` would be a hot path. Never `-1`.
- **Redaction**: use a DTO that does not declare the sensitive column, not `ClassSerializerInterceptor`/`@Exclude`.
- **Client errors are allowlisted, never copied from the thrown error.** Every 5xx is generic in every environment, and `errors[]` never echoes the rejected value. Full causes go to logs/Sentry under `requestId`.
- **`X-Request-Id` is automatic**: never set it in a controller. A layer that needs it calls `ensureRequestIds(req.raw, req.headers)`, never `resolveRequestId()`.
- Sorting is `?sort=field:desc,…`. Filtering is plain `key=value` or a query DTO, no `?filter[f][op]=v`.

Full guides: `docs/error-handling.md`, `docs/code-standards.md`.

## Documentation map

`docs/contributor-gotchas.md` (read first) · `architecture.md` · `getting-started.md` · `creating-a-module.md` · `domain-module-anatomy.md` · `environment.md` · `deployment.md` · `security.md` · `authentication-flow.md` · `observability.md` · `troubleshooting.md` · `runbook.md` · `code-standards.md` · `error-handling.md` · `scaling-to-services.md` · `forking.md` · `CONTRIBUTING.md` (repo root)

If the `code-review-graph` MCP server is configured, prefer it to Grep/Glob/Read when you explore.
