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

Node 24 · pnpm 11.14 · TypeScript 6 · NestJS 12 + Fastify 5 · Prisma 7 (`@prisma/adapter-pg`) · Better Auth 1.7 · Vitest 5 + Testcontainers · Webpack 5 + swc.

Three things that are **not** what you would guess:

- Auth is **Better Auth cookie sessions, not JWT**. Cookie `better-auth.session_token`, mounted at `/api/auth/*`. Never reintroduce refresh-token / access-token / JWT-blacklist plumbing.
- Test runner is **Vitest, not Jest**.
- Builds do **no type-checking** (swc transpiles per-file). Type errors surface only in the separate `typecheck` target. Consequence: **interface/type-only imports MUST use `import type`** — a value import of an interface used as an `@Inject` param type leaks into `design:paramtypes` and webpack warns `export 'X' was not found`. Class imports stay value imports.

## Architecture & boundaries

DDD layering enforced by Nx tags + `@nx/enforce-module-boundaries` (`eslint.config.mjs`); folder-to-folder edges inside the `modules` and `infra` groups are enforced by the custom `libs-groups/no-cross-context-imports` rule:

| Tag                                                | May depend on                                                |
| -------------------------------------------------- | ------------------------------------------------------------ |
| `scope:api`                                        | modules, composition, infra, core, shared, contracts         |
| `scope:worker` / `scope:scheduler`                 | modules, infra, core, shared, contracts (**no** composition) |
| `scope:composition`                                | modules, composition, infra, core, shared, contracts         |
| `scope:modules`                                    | infra, core, shared, contracts                               |
| `scope:infra`                                      | core, shared, contracts, infra                               |
| `scope:core` / `scope:contracts`                   | shared                                                       |
| `scope:shared` / `scope:tools` / `scope:migration` | nothing (leaves)                                             |
| `scope:client`                                     | shared, contracts                                            |
| `scope:testing`                                    | modules, infra, core, shared, contracts                      |

**Boundaries are sacred.** If lint fails on `@nx/enforce-module-boundaries` or `libs-groups/no-cross-context-imports`, fix the architecture — never relax the rule and never add a cross-module import. Cross-context aggregation goes through `scope:composition`, one-way. The `scope:modules` and `scope:infra` rows are scope-level only: all contexts live in one `modules` project and all adapters in one `infra` project, so they say nothing about edges between folders — those are what `libs-groups/no-cross-context-imports` constrains.

Inside `libs/modules/src/<ctxA>/`, importing `@nestjs-fastify-nx/modules/<ctxB>` (`ctxB !== ctxA`) is an error, and every consumer (apps, composition) must import through a context barrel — `@nestjs-fastify-nx/modules/<ctx>/<internal-path>` is an error everywhere. The one allowed subpath is `@nestjs-fastify-nx/modules/<ctx>/contract`: the per-event payload schemas a context publishes. Apps and composition may import it freely; another context may import it only along an edge declared in `CONTRACT_EDGES` (`tools/generators/src/eslint-rules/no-cross-context-imports.mjs`), and the edges must stay acyclic. A contract file may import only `zod`, `@nestjs-fastify-nx/shared` and files inside its own `contract/` folder.

Table ownership is enforced too. `libs-groups/prisma-table-ownership` (type-aware, `libs/modules/src/**` and `apps/*/src/**`) gives every Prisma model one owner in `tools/generators/src/eslint-rules/table-ownership.map.mjs` and reports a delegate call, a relation key or a raw-SQL table that the accessor neither owns nor holds a named grant for. A `read` grant does not permit writes. A new model needs an owner, or the map spec fails. Add a grant only for a real, reviewed exception — never to silence the rule.

The `infra` group is `libs/infra/src/<folder>/` for `auth`, `authorization`, `database`, `i18n`, `messaging`, `observability`, `redis`, `storage` — one Nx project (`infra`, tag `scope:infra`) and one workspace package. `libs/infra/package.json` maps `./<folder>` → `./src/<folder>/index.ts` (plus `./authorization/testing`); consumers import `@nestjs-fastify-nx/infra/<folder>` and deep subpaths are an error. Sibling folders may import only along the documented DAG — `auth → database, i18n`, `authorization → auth, database`, `messaging → database`; every other cross-folder import is an error. Cross-group imports (`modules → infra`, `apps → infra`) are allowed and stay with `@nx/enforce-module-boundaries`.

`scope:composition` libs are **orchestrators only**: wire routes, call CQRS handlers from several modules. A `domain/` or `application/` layer growing inside one means the rule is being broken — the logic belongs in the owning module, and what is missing is a domain event. Lint will not catch this.

Test files (`*.spec.ts`, `*.integration.ts`, `e2e/**`) are exempt from boundary rules.

## Where things live

```
apps/{api,worker,scheduler,migration}/     api owns HTTP+GraphQL+WS; e2e at apps/api/e2e/
libs/modules/src/<context>/                 bounded-context folders — one group project (see below)
libs/composition/admin/                    cross-context orchestration + Bull Board
libs/infra/src/<folder>/                   adapters — one group project (see above)
libs/{core,contracts,shared}/              errors, outbox · DTOs · utils
libs/testing/                              Testcontainers + DatabaseCleaner harness
libs/api-client/                           Orval output from the live OpenAPI spec
prisma/ docker/ scripts/ docs/ tools/generators/
```

## Module anatomy (tier ladder)

A bounded context is a **folder** under `libs/modules/src/<context>/` — the whole group is ONE Nx project (`modules`, tag `scope:modules`) and ONE workspace package. `libs/modules/package.json` maps `./<ctx>` → `./src/<ctx>/index.ts` per context; consumers import `@nestjs-fastify-nx/modules/<ctx>`. No per-context project, package, or tsconfig exists.

- **Leaf** (default for a new context): flat folder. `<ctx>.module.ts`, `index.ts`, `<ctx>.controller.ts` + spec, `<ctx>.dto.ts`, one colocated operation file per command/query (`create-<ctx>.ts` holds both the `Command` and its `@CommandHandler`), `<ctx>-repository.port.ts`, `prisma-<ctx>.repository.ts` + colocated `.integration.spec.ts`. An entity or value-object file may sit flat when invariants demand it.
- **Engine** (promoted, not preemptive): the same context folder **may** grow DDD subfolders — `domain/{entities,value-objects,ports}/` (optional), `application/{commands,queries,listeners,ports,dto}/` (optional), `infrastructure/{repositories,dispatchers}/` (optional), `presentation/{controllers,dto}/` (optional, plus context-specific subfolders such as `upload`'s `presentation/multipart/`), `testing/` (optional). A context creates only the ones it needs: `upload` has `application/ports/` + `infrastructure/dispatchers/`, `users` has `domain/value-objects/`, and several engines have no `application/dto/`. Command/query files stay **colocated** (one file per operation holding both the class and its handler), specs sit next to sources, and `<ctx>.module.ts` / `<ctx>-listeners.module.ts` / `index.ts` stay at the context-folder root.
- **Composition**: unchanged (`libs/composition/*`), orchestrator-only, still one Nx project each.

Rules that bite:

- DTO naming is **always singular**: `<ctx>.dto.ts` (leaf) or `presentation/dto/<name>.dto.ts` (engine) is the presentation DTO. `class-validator` belongs only in DTO files; `@nestjs/swagger` only in presentation DTOs and controllers (`<ctx>.dto.ts` / `<ctx>.controller.ts` in a leaf, `presentation/**` in an engine) — operation files and ports stay framework-agnostic. Application result types are **pure TS**: in the operation files for a leaf, in `application/dto/` when several engine operations share them; a presentation DTO is never reused as an application type.
- A repository port goes in `<ctx>-repository.port.ts` (leaf) or `domain/ports/<name>.port.ts` (engine); an outbound capability with no domain meaning (queue dispatcher, mailer) gets its own `<name>.dispatcher.ts` under `application/ports/` (engine) or a flat `<name>.dispatcher.ts` file.
- **CQRS**: handlers are found by the bus explorer (`CqrsModule.forRoot()` per runnable app) — never inject a handler directly, dispatch through `CommandBus`/`QueryBus`. Commands/queries extend `Command<T>`/`Query<T>`; the barrel exports them and their result types, **not** the handlers.
- **Domain events flow through the outbox**, never the in-memory `@nestjs/cqrs` EventBus, and never `eventEmitter.emit()` / `queue.add()` from a command handler — those are lost on rollback. Two producer paths and the full ruleset: `docs/contributor-gotchas.md`.

## Common workflows

```bash
./scripts/gen-env.sh && pnpm install    # bootstrap; ./scripts/doctor.sh to verify prerequisites
./scripts/build-dev.sh                  # build + boot full dev stack
./scripts/dev.sh [app]                  # hot reload: infra in Docker, app on host

pnpm nx affected -t lint test build typecheck --base=origin/main   # the gate
pnpm nx test <project> -- --coverage    # coverage is CI-only locally; reproduce before pushing
pnpm nx run api:e2e                     # Testcontainers; TESTCONTAINERS_REUSE=true to persist

pnpm db:migrate --name <slug>           # new migration; see the migration policy below
pnpm db:deploy | db:seed | db:studio | db:generate
pnpm codegen:full                       # OpenAPI spec → orval → libs/api-client
pnpm sync | reset | clean | graph        # after creating libs / stale caches
pnpm gen:module <name> | gen:composition | gen:lib | gen:app | rm:module | rm:project
```

**A new _package_ needs `pnpm install` before it resolves** (`gen:lib`, `gen:composition`). There are no `tsconfig` `paths` — `@nestjs-fastify-nx/*` resolves through pnpm workspace symlinks, so a `workspace:*` entry is inert until install runs. A new _folder module_ (`gen:module`) does **not** need an install: it resolves through the `libs/modules` group package's exports map the moment the folder + entry exist. `nx sync` maintains tsconfig references only; it does **not** maintain `package.json` dependencies.

**Every schema change is a new migration.** Change `prisma/schema.prisma`, then run `pnpm db:migrate --name <slug>`. Prisma creates the folder `prisma/migrations/<timestamp>_<slug>/`. Never edit a migration that a database has applied: Prisma records a checksum for each applied migration and reports a changed file as a mismatch. `20260501000000_init` is the frozen baseline. Do not edit it and do not fold new changes into it. Make each migration additive where possible (expand, backfill, contract), so that a deploy never needs a reset.

## Conventions agents must respect

1. **Production quality only** — public boilerplate, not a prototype. No half-finished code, no TODOs in main.
2. **Zero comments in new code.** Not "few" — zero, including JSDoc and TODO. Meaning is carried by naming, small functions, explicit types and tests. Anything that cannot be is a _decision_ and belongs in `docs/adr/`. Pre-existing comments stay; never run a comment-stripping sweep as a side effect.
3. **No mocks for DB tests** — integration tests hit real Postgres via Testcontainers (`libs/testing`).
   **Test behaviour, not wiring.** Do not write a unit spec for a controller, resolver or module that only forwards to a bus or a provider — the types and the e2e suite cover it. Keep a controller spec only for logic the controller itself owns (guards and role metadata, caller scoping, a refusal path). Do not add a mocked-repository unit spec for a handler that only calls one repository method; its repository integration spec is the test. One test per behaviour: no near-duplicate cases that differ only in input values a boundary does not separate.
4. **e2e lives at `apps/api/e2e/`**, never `apps/api/test/`. Use `createTestApp()`.
5. **Conventional Commits** (lefthook + commitlint): `feat|fix|chore|test|docs|refactor|ci|perf|build|revert|style`, subject lowercase, ≤100 chars.
6. **Validation is declarative.** Pipes and decorators, not hand-rolled `if`/regex. Id path params MUST be `@Param('id', new ParseUUIDPipe({ version: '7' }))` — a bare `ParseUUIDPipe` accepts any version. Read the caller via `@CurrentUser() user: AuthenticatedSession` from `@nestjs-fastify-nx/infra/auth` — never `@Req() req: FastifyRequest & { user }`, and never a per-module copy of that decorator. Reserve `if`/`else` for authorization logic no decorator can express.
7. **Pre-commit gate (mandatory)**: `pnpm nx affected -t lint test build typecheck --base=origin/main` — `origin/main`, not `main`, or `affected` silently returns nothing. Changes under `apps/api/` also need `pnpm nx run api:e2e`. Locally, lefthook runs on pre-commit lint-staged (staged files), `nx affected -t typecheck --uncommitted` and a staged secret scan (all three skipped on merge/rebase); on pre-push the origin/main-scoped lint+typecheck and a full-history gitleaks scan. The full gate (test/build/e2e) runs in CI. Coverage thresholds are 60% for every project via `vitest.shared.ts`, minus the files each project lists in `coverageExclude`; `libs/testing` sets its thresholds to 0 because its Testcontainers harness cannot be unit-tested.
8. **Authorization has two axes that must not be mixed.** `User.role` (`ADMIN`/`USER`) + `@Roles()` is the _provider's own staff_, for back-office surfaces only. Every tenant-facing endpoint uses `@RequirePermission()` + `PermissionGuard` instead. Putting `@Roles('ADMIN')` on a tenant endpoint locks out the org owner **and** exposes other tenants. Two engines (Better Auth's plugin for `/api/auth/organization/*`, `PostgresPbacAdapter` for `/api/v1/*`) must stay in step — details in `docs/contributor-gotchas.md`.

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

`docs/contributor-gotchas.md` (read first) · `architecture.md` · `getting-started.md` · `creating-a-module.md` · `domain-module-anatomy.md` · `environment.md` · `deployment.md` · `security.md` · `authentication-flow.md` · `observability.md` · `troubleshooting.md` · `runbook.md` · `code-standards.md` · `error-handling.md` · `scaling-to-services.md` · `adr/` · `CONTRIBUTING.md` (repo root)

## Knowledge graph (code-review-graph MCP)

Only when the `code-review-graph` MCP server is configured locally (`.mcp.json` is gitignored as machine-specific). Prefer the graph over Grep/Glob/Read when exploring: `semantic_search_nodes` / `query_graph` to find code and trace callers, callees, imports and tests; `get_impact_radius` and `get_affected_flows` for blast radius; `detect_changes` + `get_review_context` for reviews; `get_architecture_overview` for structure. It auto-updates on file changes. Fall back to file scanning only where the graph does not reach.
