<!-- nx configuration start-->
<!-- Leave the start & end comments to automatically receive updates. -->

## General Guidelines for working with Nx

- For navigating/exploring the workspace, invoke the `nx-workspace` skill first - it has patterns for querying projects, targets, and dependencies
- When running tasks (for example build, lint, test, e2e, etc.), always prefer running the task through `nx` (i.e. `nx run`, `nx run-many`, `nx affected`) instead of using the underlying tooling directly
- Prefix nx commands with the workspace's package manager (e.g., `pnpm nx build`, `npm exec nx test`) - avoids using globally installed CLI
- You have access to the Nx MCP server and its tools, use them to help the user
- For Nx plugin best practices, check `node_modules/@nx/<plugin>/PLUGIN.md`. Not all plugins have this file - proceed without it if unavailable.
- NEVER guess CLI flags - always check nx_docs or `--help` first when unsure

## Scaffolding & Generators

- For scaffolding tasks (creating apps, libs, project structure, setup), ALWAYS invoke the `nx-generate` skill FIRST before exploring or calling MCP tools

## When to use nx_docs

- USE for: advanced config options, unfamiliar flags, migration guides, plugin configuration, edge cases
- DON'T USE for: basic generator syntax (`nx g @nx/react:app`), standard commands, things you already know
- The `nx-generate` skill handles generator discovery internally - don't call nx_docs just to look up generator syntax

<!-- nx configuration end-->

---

# Project: nestjs-fastify-nx

> This file is the single source of agent instructions. `CLAUDE.md` only imports it with `@AGENTS.md`. Edit this file, not `CLAUDE.md`.

Production-grade NestJS + Fastify + Nx monorepo. DDD/CQRS, Better Auth (cookie sessions), GraphQL (Mercurius), Socket.io, BullMQ, OpenTelemetry, Sentry. Four runnable apps: `api`, `worker`, `scheduler`, `migration`.

**Read `docs/contributor-gotchas.md` before you change dependencies, `main.ts`, the outbox, metrics, or auth rate-limiting.** It holds the failure modes that are easy to cause and hard to see in a review. This file does not repeat them.

## Language

Reply to the maintainer in **Vietnamese**. Code, identifiers, commit messages, and committed documentation stay in English.

## Stack

Three things that are **not** what you would guess:

- Auth is **Better Auth cookie sessions, not JWT**. Cookie `better-auth.session_token`, mounted at `/api/auth/*`. Never reintroduce refresh-token / access-token / JWT-blacklist plumbing.
- Test runner is **Vitest, not Jest**.
- Builds do **no type-checking** (swc transpiles per-file). Type errors surface only in the separate `typecheck` target. Consequence: **interface/type-only imports MUST use `import type`** — a value import of an interface used as an `@Inject` param type leaks into `design:paramtypes` and webpack warns `export 'X' was not found`. Class imports stay value imports.

## Architecture & boundaries

**`docs/code-standards.md` is the authority, not the existing code.** If the two disagree, follow the standard. Do not use existing code as proof that a pattern is correct. A rule has no exception: ESLint ignores inline disables, and an exempt list is not a correction. Read its "Forbidden" and "Common pitfalls" tables before you write code. `tools/generators/src/eslint-rules/file-kinds.map.mjs` holds each kind of file and the imports that it can use. `architecture-rules.mjs` in the same folder holds the convention rules.

**The architecture is a closed map.** ESLint refuses each file, folder and npm package that no map declares (`architecture/known-file`, `boundaries/dependencies`). If lint refuses new code, first move it to a kind that exists: an external service goes behind a port with an adapter in `infrastructure/`. If the project needs a new folder or package, declare it in `project.map.mjs`, and tell the maintainer about the entry. A project that started from this boilerplate puts all its own data in `project.map.mjs` and does not edit the other rule files. Read `docs/forking.md`.

DDD layering enforced by Nx tags + `@nx/enforce-module-boundaries` (`eslint.config.mjs`); folder-to-folder edges inside the `modules` and `infra` groups are enforced by the custom `libs-groups/no-cross-context-imports` rule:

The tag matrix is in `docs/architecture.md` (Module Boundary Rules).

**Boundaries are sacred.** If lint fails on `@nx/enforce-module-boundaries` or `libs-groups/no-cross-context-imports`, fix the architecture — never relax the rule and never add a cross-module import. Cross-context aggregation goes through `scope:composition`, one-way. The `scope:modules` and `scope:infra` rows of that matrix are scope-level only: all contexts live in one `modules` project and all adapters in one `infra` project, so they say nothing about edges between folders — those are what `libs-groups/no-cross-context-imports` constrains.

Inside `libs/modules/src/<ctxA>/`, importing `@nestjs-fastify-nx/modules/<ctxB>` (`ctxB !== ctxA`) is an error, and every consumer (apps, composition) must import through a context barrel — `@nestjs-fastify-nx/modules/<ctx>/<internal-path>` is an error everywhere. The one allowed subpath is `@nestjs-fastify-nx/modules/<ctx>/contract`: the per-event payload schemas a context publishes, and the ports that other contexts call (interface, injection token, input and result types). A port that other contexts call lives in the `contract/` of the context that owns it, never in `libs/core`. Apps and composition may import it freely; another context may import it only along an edge declared in `CONTRACT_EDGES` (`tools/generators/src/eslint-rules/context-edges.map.mjs`, or `contractEdges` in `project.map.mjs`), and the edges must stay acyclic. A contract file may import only `zod`, `@nestjs-fastify-nx/shared` and files inside its own `contract/` folder.

Table ownership is enforced too. `libs-groups/prisma-table-ownership` (type-aware, `libs/modules/src/**`, `libs/infra/src/**` and `apps/*/src/**`) gives every Prisma model one owner in `tools/generators/src/eslint-rules/table-ownership.map.mjs` and reports a delegate call, a relation key or a raw-SQL table that the accessor does not own. **Only the owner writes a table; no grant can permit a write.** `TABLE_GRANTS` declares each read of a table of another owner, with a reason and the spec that covers it. A new model needs an owner, or the map spec fails. Add a read only for a guard that resolves the caller, or for one SQL statement that must join, filter or sort across two tables. In all other cases, use a port or an event.

**The scheduler holds no rule.** A cron method in `apps/scheduler` keeps the schedule, runs through `LeaderJobRunner` and dispatches a command of the context that owns the data.

The `infra` group is `libs/infra/src/<folder>/` for `auth`, `authorization`, `database`, `i18n`, `mail`, `messaging`, `observability`, `redis`, `storage` — one Nx project (`infra`, tag `scope:infra`) and one workspace package. `libs/infra/package.json` maps `./<folder>` → `./src/<folder>/index.ts` (plus `./authorization/testing`, and `./auth/testing` for specs only); consumers import `@nestjs-fastify-nx/infra/<folder>` and deep subpaths are an error. Sibling folders may import only along the documented DAG — `auth → database, i18n`, `authorization → auth, database`, `messaging → database`; every other cross-folder import is an error. Cross-group imports (`modules → infra`, `apps → infra`) are allowed and stay with `@nx/enforce-module-boundaries`.

`scope:composition` libs are **orchestrators only**: wire routes, call CQRS handlers from several modules. A `domain/` or `application/` layer growing inside one means the rule is being broken — the logic belongs in the owning module, and what is missing is a domain event. Lint refuses both folders and the database there.

The boundary rules apply to production code. They do not apply to `*.spec.ts` and `e2e/**`. In `testing/**`, a file can have any name and import any npm package, but the Nx tags, the edges between contexts and the table owners still apply. An `in-memory-*` file outside `testing/` obeys all the rules.

## Module anatomy (tier ladder)

Read `docs/domain-module-anatomy.md` before you create, promote, or restructure a context. A new context starts as a flat leaf. Promote it to engine only when invariants or the listener count force it.

### Create a module with the generator

**Always create a context with `pnpm gen:module <name>`, and an orchestrator with `pnpm gen:composition <name>`.** Do not create the folder by hand, and do not copy another context. The generator writes the permission file of the resource (`libs/shared/src/lib/permission-catalog/<name>.ts`) and guards each route with `@RequirePermission()`. A folder made by hand misses one of them.

After `gen:module`, complete these steps in the same change. Details: `docs/creating-a-module.md`.

1. Add the model to `prisma/contract.prisma`, then run `pnpm db:fold-init`. A model with an `organizationId` column needs `@@rls` and a `policy_all` block in the same file.
2. Add the owner of the model to `tableOwners` in `tools/generators/src/eslint-rules/project.map.mjs`. In the boilerplate itself, use `TABLE_OWNERS` in `table-ownership.map.mjs`.
3. Import the module in `apps/api/src/app/app.module.ts` and in `apps/api/src/common/swagger/codegen-app.module.ts`. Then run `pnpm codegen:full`.
4. Replace the example fields and operations with the real ones. Give the permissions to the roles that need them.

If the generated code breaks a rule, correct the template in `tools/generators/src/generators/module/`, not only the copy. Remove a context with `pnpm rm:module <name>`, and a composition project with `pnpm rm:project composition-<name>`.

Rules that bite:

- DTO naming is **always singular**: `<ctx>.dto.ts` (leaf) or `presentation/dto/<name>.dto.ts` (engine) is the presentation DTO. `class-validator` belongs only in DTO files; `@nestjs/swagger` only in presentation DTOs and controllers (`<ctx>.dto.ts` / `<ctx>.controller.ts` in a leaf, `presentation/**` in an engine) — operation files and ports stay framework-agnostic. Application result types are **pure TS**: in the operation files for a leaf, in `application/dto/` when several engine operations share them; a presentation DTO is never reused as an application type.
- A repository port goes in `<ctx>-repository.port.ts` (leaf) or `domain/ports/<name>.port.ts` (engine); an outbound capability with no domain meaning (queue dispatcher, mailer) gets its own `<name>.dispatcher.ts` under `application/ports/` (engine) or a flat `<name>.dispatcher.ts` file.
- A port that another context calls goes in `contract/<name>.ts` of the owning context, and the owning context implements it. Its types use primitives and `@nestjs-fastify-nx/shared` types only. A value object stays inside the context.
- **CQRS**: handlers are found by the bus explorer (`CqrsModule.forRoot()` per runnable app) — never inject a handler directly, dispatch through `CommandBus`/`QueryBus`. Commands/queries extend `Command<T>`/`Query<T>`; the barrel exports them and their result types, **not** the handlers.
- **Domain events flow through the outbox**, never the in-memory `@nestjs/cqrs` EventBus, and never `eventEmitter.emit()` / `queue.add()` from a command handler — those are lost on rollback. **The outbox is not a queue**: an event reports a committed state change, and a listener only writes a row of its context or adds a BullMQ job. Read "What the outbox is for" in `docs/code-standards.md` before you add an event, a queue or a broker. Two producer paths and the full ruleset: `docs/contributor-gotchas.md`.

### Where a port lives

| Port                                                                    | Example                                                           | Location                                                                                                                                                                |
| ----------------------------------------------------------------------- | ----------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Repository port that only its context uses                              | `notification-repository.port.ts`                                 | The context folder (leaf) or `domain/ports/` (engine)                                                                                                                   |
| Port that another context calls                                         | A directory of customers that an inbox context reads              | `contract/` of the owning context. The owning context implements it                                                                                                     |
| Port for an external provider with more than one adapter                | Shipping carrier, payment provider, marketplace                   | The owning context: the port in `application/ports/`, the real adapters and a fake adapter in `infrastructure/`. If another context calls it, publish it in `contract/` |
| Technical capability that every context calls                           | `AUTHORIZATION_PORT`, `EVENT_PUBLISHER_PORT`                      | `libs/core`, with the adapter in `libs/infra`                                                                                                                           |
| Registry that contexts add entries to and one context reads at run time | A catalog of actions that one context runs for the other contexts | A generic interface in `libs/core`                                                                                                                                      |

- If the name of a port contains a business noun (customer, order, a platform name), the port does not go in `libs/core`.
- If two contexts need each other, one direction is a port and the other direction is a domain event. `CONTRACT_EDGES` must stay acyclic.
- A consumer can define its own port and an adapter that calls the `contract/` of the owner. Do this only when the consumer needs a model that is different from the model of the owner.

## Common workflows

```bash
./scripts/gen-env.sh && pnpm install    # bootstrap; ./scripts/doctor.sh to verify prerequisites
./scripts/build-dev.sh                  # build + boot full dev stack
./scripts/dev.sh [app]                  # hot reload: infra in Docker, app on host

pnpm gate                               # workspace checks, format, lint, typecheck, test, build (affected)
VITEST_LANE=all pnpm nx test modules -- src/<ctx>/   # all specs of one context; Docker is necessary
pnpm nx run api:e2e                     # Testcontainers; TESTCONTAINERS_REUSE=true to persist

pnpm db:fold-init                       # rebuild init from prisma/contract.prisma; see the migration policy below
pnpm codegen:full                       # OpenAPI spec → orval → libs/api-client
pnpm gen:module <name> | gen:composition | gen:lib | gen:app | rm:module | rm:project
```

**A new _package_ needs `pnpm install` before it resolves** (`gen:lib`, `gen:composition`). There are no `tsconfig` `paths` — `@nestjs-fastify-nx/*` resolves through pnpm workspace symlinks, so a `workspace:*` entry is inert until install runs. A new _folder module_ (`gen:module`) does **not** need an install: it resolves through the `./*` entry of the `libs/modules` exports map the moment the folder exists. `nx sync` maintains tsconfig references only; it does **not** maintain `package.json` dependencies.

**The boilerplate keeps one migration: `20260501T0000_init`.** Change `prisma/contract.prisma`, and run `pnpm db:fold-init`. It writes `migration.ts`, `migration.json`, `ops.json` and the snapshot again: do not edit these files. Write SQL that the contract cannot express (triggers, partitions, functions) in `init.sql` in the same folder. `pnpm check:workspace` refuses a second migration until a project adds the first one to `frozenMigrations`. A database that ran an earlier `init` does not accept the new one, so create the local database again: this deletes its data. Ask the maintainer before you do this. **Never run `prisma db update`**: it deletes the partitions of `audit_logs`. A project that goes to production stops the fold: read "Database Migrations" in `docs/deployment.md`.

## Conventions agents must respect

1. **Production quality only** — public boilerplate, not a prototype. No half-finished code, no TODOs in main.
2. **Zero comments in new code.** Not "few" — zero, including JSDoc and TODO. Meaning is carried by naming, small functions, explicit types and tests. Anything that cannot be goes in the relevant guide under `docs/`. Pre-existing comments stay; never run a comment-stripping sweep as a side effect.
3. **Write a test only when it can find a fault that matters.** Do not write a test for each change. Write one for a rule about money or access, a business rule with branches, concurrency or idempotency, SQL that has logic, a read that `TABLE_GRANTS` declares, and a bug in behaviour. Do not write one for CRUD without a rule, wiring, a standard DTO, configuration or a refactor, and never only to increase the coverage. Do not add a test step to each task of a plan. This rule has priority over a skill that asks for a test for each change. The full list is in "When to write a test" in `docs/code-standards.md`.
   **One behaviour suite per context, no fake repository.** `<ctx>.integration.spec.ts` sends commands and queries through `createModuleHarness()` (`libs/testing`) with real PostgreSQL. Lint refuses a mock of a project file, a fake repository and a cast to a repository port in `libs/modules`. Write a unit spec only for a pure rule (entity, value object, policy). Use e2e only for a flow across contexts. Two suites already check the row-level security policy of each table and the authentication and id validation of each route: do not repeat them. Run one suite with `pnpm nx test modules -- <suite>.integration`, and all the specs of a context with `VITEST_LANE=all pnpm nx test modules -- src/<ctx>/` (Docker is necessary). After you write a test for a rule about money or access, break the rule and make sure that the test fails. If old specs of a project use a fake repository, read "Replace the fake repositories of your contexts" in `docs/forking.md`.
   **Test behaviour, not wiring.** Do not write a unit spec for a controller, resolver or module that only forwards to a bus or a provider — the types and the e2e suite cover it. Keep a controller spec only for logic the controller itself owns (guards and role metadata, caller scoping, a refusal path). One test per behaviour: no near-duplicate cases that differ only in input values a boundary does not separate. Read "Testing" in `docs/code-standards.md`.
4. **e2e lives at `apps/api/e2e/`**, never `apps/api/test/`. Use `createTestApp()`.
5. **Conventional Commits** (lefthook + commitlint): `feat|fix|chore|test|docs|refactor|ci|perf|build|revert|style`, subject lowercase, ≤100 chars.
6. **Validation is declarative.** Pipes and decorators, not hand-rolled `if`/regex. Id path params MUST be `@Param('id', new ParseUUIDPipe({ version: '7' }))` — a bare `ParseUUIDPipe` accepts any version. Read the caller via `@CurrentUser() user: AuthenticatedSession` from `@nestjs-fastify-nx/infra/auth` — never `@Req() req: FastifyRequest & { user }`, and never a per-module copy of that decorator. Reserve `if`/`else` for authorization logic no decorator can express. Lint refuses a regular expression for a UUID, an integer or an ISO date.
7. **Pre-push gate (mandatory)**: run `pnpm gate` one time, before you push, not for each commit. The commit hook runs only lint, typecheck and a secret scan. The base branch comes from `defaultBase` in `nx.json` (`origin/main`). Do not use `main`, or `affected` silently returns nothing. Changes under `apps/api/` also need `pnpm nx run api:e2e`. The full gate (test/build/e2e) runs in CI. No project has a coverage threshold. Do not add one: a percentage makes people write tests that find nothing.
8. **Authorization has two axes that must not be mixed.** `User.role` (`ADMIN`/`USER`) + `@Roles()` is the _provider's own staff_, for back-office surfaces only. Every tenant-facing endpoint uses `@RequirePermission()` + `PermissionGuard` instead. Lint refuses a route that declares none of `@RequirePermission()`, `@Roles()`, `@Public()` and `@AnySignedInCaller()`; use the last one only when the operation itself decides. Putting `@Roles('ADMIN')` on a tenant endpoint locks out the org owner **and** exposes other tenants. Two engines (Better Auth's plugin for `/api/auth/organization/*`, `PostgresPbacAdapter` for `/api/v1/*`) must stay in step — details in `docs/contributor-gotchas.md`.

### API contract (fixed)

Successful 2xx returns the resource **directly** — no `{ data, meta }` envelope. Lists return `ListResponseDto<T>` via `@ApiPaginatedResponse`. Errors are **RFC 9457 Problem Details** from the global filter; never hand-roll an error body. camelCase JSON keys, snake_case `code` values from `ERROR_CODES`, kebab-case headers.

**Throw `DomainException` and pick a `kind`, never a status** — the same handlers run under REST, GraphQL and the scheduler, so only the transport assigns one. Never `extends HttpException` in `libs/core`, a domain entity, or an application handler.

| `kind`        | Status | Throw when                                                        |
| ------------- | ------ | ----------------------------------------------------------------- |
| `malformed`   | 400    | Input could not be parsed at all                                  |
| `validation`  | 422    | Parsed but broke a fixable rule — the default                     |
| `not_found`   | 404    | Absent, or the caller must not learn it exists                    |
| `conflict`    | 409    | Duplicate key, stale version, work in flight                      |
| `forbidden`   | 403    | Authenticated but not permitted                                   |
| `unavailable` | 503    | A downstream dependency is unreachable; always `permanent: false` |

`permanent` defaults to **true**: a rejected rule never becomes valid by waiting, so the outbox parks the row instead of burning retries. Set it to `false` only for a conflict a later attempt could genuinely win.

- **Pagination**: cursor is the default (`?limit=&startingAfter=`). Offset is allowed only for true jump-to-page UX — document why on the controller. Cursor MUST be `base64url(${sortField.toISOString()}:${id})`, never the bare id, or rows with equal timestamps duplicate across pages.
- **`totalCount`**: omit it when `COUNT(*)` would be a hot path. `undefined` _is_ the "unknown" signal — never `-1`.
- **Redaction is explicit DTO mapping**, not `ClassSerializerInterceptor`/`@Exclude`: purpose-built DTOs simply do not declare sensitive columns.
- **Client error output is allowlisted, never copied from the thrown error.** Every 5xx is generic in every environment; `errors[]` never echoes the rejected value. Full causes go to logs/Sentry under `requestId`.
- **`X-Request-Id` is automatic** — never set it in a controller. Any layer needing it calls `ensureRequestIds(req.raw, req.headers)`, never `resolveRequestId()`.
- Sorting `?sort=field:desc,…`; filtering plain `key=value` or a dedicated query DTO — no `?filter[f][op]=v`.

Full guides: `docs/error-handling.md`, `docs/code-standards.md`.

## Documentation map

`docs/contributor-gotchas.md` (read first) · `architecture.md` · `getting-started.md` · `creating-a-module.md` · `domain-module-anatomy.md` · `environment.md` · `deployment.md` · `security.md` · `authentication-flow.md` · `observability.md` · `troubleshooting.md` · `runbook.md` · `code-standards.md` · `error-handling.md` · `scaling-to-services.md` · `forking.md` · `CONTRIBUTING.md` (repo root)

## Knowledge graph (code-review-graph MCP)

If the `code-review-graph` MCP server is configured, prefer it to Grep/Glob/Read when you explore. Use file scans only where the graph does not reach.
