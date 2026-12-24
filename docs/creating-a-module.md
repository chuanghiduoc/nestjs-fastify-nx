# Creating a New Module

> Want to understand what each generated file is _for_ before you start? Read
> [`domain-module-anatomy.md`](./domain-module-anatomy.md) — it explains the tier
> ladder (leaf → engine → composition) and every file type with real examples
> from the `users` and `sessions` modules.

## Quick Start

```bash
pnpm gen:module products             # → libs/modules/src/products/ (folder in the group)
pnpm gen:composition billing-report  # → libs/composition/billing-report (Nx project)

# Equivalent raw generator:
pnpm nx g @nestjs-fastify-nx/tools-generators:module --name=products
```

`pnpm gen:module` scaffolds a **leaf-tier folder** inside the `libs/modules` group and wires the `./products` entry into `libs/modules/package.json`'s exports map. No project is created, nothing is installed, nothing is synced — the import `@nestjs-fastify-nx/modules/products` resolves immediately through the group package. The name must be kebab-case (e.g. `products`, `order-items`).

The generator also declares the permissions of the new module in a file of its own. For `products` it adds:

- `libs/shared/src/lib/permission-catalog/products.ts`, with the type `products`, the actions `read` and `create`, and the scope `organization`. The catalog derives `RESOURCE_TYPES.PRODUCTS`, `PERMISSIONS.PRODUCTS_READ` and `PERMISSIONS.PRODUCTS_CREATE` from this file.
- One line in `libs/shared/src/lib/permission-catalog/index.ts`. If two branches each add a module, Git keeps the lines of both branches, because `.gitattributes` sets `merge=union` for this file.

The generated controller guards each route with `@RequirePermission()`. Only `owner` and `admin` hold the new permissions, because they hold every permission. To give an action to another role, add it to `roles` in the file of the resource: `roles: { member: ['read'] }`. If the catalog already holds the resource, the generator stops and changes nothing.

`pnpm gen:composition` scaffolds an orchestrator **project** under `libs/composition/` and runs `nx sync` + `pnpm install` (a new package needs its workspace symlink before it resolves). It registers a `<NAME>_READ` permission, which guards the example route.

To remove a folder module later: `pnpm rm:module products` (deletes the folder, drops the exports-map entry, prints leftover imports, permissions and table owners). To remove a composition project: `pnpm rm:project composition-billing-report`.

Omit `--name` on the raw generator to be prompted interactively. Use `--directory=composition` when the module is a cross-cutting aggregate (default is `modules`).

## Generated Structure (leaf)

```
libs/modules/src/products/
├── products.module.ts                        # wires repository + handlers + controller
├── index.ts                                  # public barrel — commands/queries + result types, never handlers
├── products.controller.ts                    # HTTP surface, bus dispatch
├── products.dto.ts                            # presentation DTOs — class-validator here, @ApiProperty on responses
├── create-products.ts                        # colocated: CreateProductsCommand + @CommandHandler
├── list-products.ts                          # colocated: ListProductsQuery + @QueryHandler
├── products-repository.port.ts               # repository port + record type
├── prisma-products.repository.ts             # Prisma adapter against the `products` delegate
└── products.integration.spec.ts             # behaviour suite: commands and queries with real PostgreSQL
```

The scaffold references the `products` Prisma delegate, so **add the Prisma model and generate the client before the first typecheck** (`pnpm db:generate`). The behaviour suite creates records, lists them for one organization and reads the pages. Change its rows when the columns of the model are final.

The import path `@nestjs-fastify-nx/modules/products` resolves through the group package's exports map — there is no `tsconfig` path alias and no per-context package. Typecheck, lint and test run on the **group project**: `pnpm nx run modules:typecheck`, `pnpm nx test modules` (the colocated unit specs) and `pnpm nx test modules -- integration` for the integration lane (`integration` is a vitest filename filter that matches only `*.integration.spec.ts`).

## Promoting a leaf to engine

When a context grows real invariants or listeners, promote it to the **engine tier**: add the DDD subfolders it actually needs inside the same context folder and move files into them. The engine tier **may** grow these folders — the tree below is the full menu, not a contract. Each engine owns a different subset of the optional folders: `upload` has `application/ports/` + `infrastructure/dispatchers/`, `users` has `domain/value-objects/`, and several engines have no `application/dto/`. The group project, exports map, barrel entry, and module wiring keep working — only import paths change.

```
libs/modules/src/products/
├── products.module.ts               # stays at the context root
├── products-listeners.module.ts     # required with a listener; import it in apps/scheduler
├── index.ts                         # stays at the context root; exports point into subfolders
├── products.integration.spec.ts     # stays at the context root; add one suite for each large feature
├── domain/
│   ├── entities/products.entity.ts (+ spec)
│   ├── value-objects/
│   └── ports/products-repository.port.ts
├── application/
│   ├── commands/create-products.ts            # Command + @CommandHandler, colocated
│   ├── queries/list-products.ts               # Query + @QueryHandler, colocated
│   ├── listeners/product-registered.listener.ts (+ spec)
│   ├── ports/                                 # outbound capabilities (queue dispatchers, …)
│   └── dto/                                   # shared pure-TS result types
├── infrastructure/
│   ├── repositories/prisma-products.repository.ts
│   └── dispatchers/
├── presentation/
│   ├── controllers/products.controller.ts
│   └── dto/products.dto.ts
└── testing/                         # row builders, fakes of external services
```

The generator does not scaffold the engine tier — promotion is a deliberate manual move (or `pnpm gen:module` a fresh leaf and port the code). Live examples: `libs/modules/src/users`, `libs/modules/src/organizations`, `libs/modules/src/upload` — each one keeps a different subset of the optional folders.

## Removing a module

```bash
pnpm rm:module products
```

Deletes `libs/modules/src/products/`, drops the `./products` exports-map entry, and lists what remains: imports of `@nestjs-fastify-nx/modules/products` in `apps/` and `libs/`, the permissions of the module, and its table owners. Remove each one. Finish with the affected gate.

## Composition Variant

Use `--directory=composition` for cross-cutting aggregates that orchestrate multiple bounded contexts
(e.g. an admin dashboard that reads from users, audit-log, and upload).

```bash
pnpm nx g @nestjs-fastify-nx/tools-generators:module --name=billing-report --directory=composition
```

This produces a presentation-only project under `libs/composition/billing-report/`:

- Project name: `composition-billing-report`
- Scope tag: `scope:composition`
- Import path: `@nestjs-fastify-nx/composition-billing-report`
- Owns `package.json`, `tsconfig.*`, `vitest.config.mts` — a real Nx project, unlike a folder module

**When to use composition vs modules:**

| Use `modules` (folder)                         | Use `composition` (project)                                  |
| ---------------------------------------------- | ------------------------------------------------------------ |
| Single bounded context (users, orders, upload) | Orchestrates 2+ bounded contexts                             |
| Owns its own Prisma model                      | Aggregates read-models from other modules                    |
| Other contexts must NOT import it              | Composition can depend on `scope:modules`; never the reverse |

Context-to-context edges inside the group are enforced by the `libs-groups/no-cross-context-imports` ESLint rule; scope-level edges by `@nx/enforce-module-boundaries`. If you find yourself needing a cross-context import inside `libs/modules/src/<ctxA>/`, extract a composition lib instead — or, when data must arrive reactively, a domain event through the outbox.

## Targets — group project vs composition project

A folder module has **no project and no targets of its own**. The single `modules` project owns `typecheck`, `lint`, and `test` for every context folder; its `vitest.config.mts` runs the unit lane and the integration lane. Nothing to edit, nothing to register.

A composition project's targets are inferred from its config files — `typecheck` (from `tsconfig.json`), `lint` (from the workspace ESLint config), and `test` (from `vitest.config.mts`). Libraries have no `build` target: the four apps bundle library source through webpack.

## Infrastructure & generic libraries

There is **no `gen:infra`** command — the folders under `libs/infra/src/` (`auth`, `authorization`,
`database`, `i18n`, `mail`, `messaging`, `observability`, `redis`, `storage`) are technical adapters, not
DDD bounded contexts, so the DDD module generator doesn't apply (it only accepts
`--directory=modules|composition`). To add one:

- **Preferred:** copy the closest existing infra folder (e.g. `libs/infra/src/redis`) into a new
  folder, then add its `./<folder>` entry to the `exports` map in `libs/infra/package.json` — the
  single `infra` project already matches the workspace conventions (`defineVitestConfig` from
  `vitest.shared.ts`, `scope:infra` tag).
- `pnpm gen:lib` / `pnpm gen:app` are raw `@nx/js:library` / `@nx/nest:application` passthroughs.
  Their Nx-default output drifts from this repo (it emits an explicit `build` target and the
  deprecated `nxViteTsPaths`/`nxCopyAssetsPlugin` vite plugins), so align it afterwards: delete the
  explicit targets and replace the generated vitest config with `defineVitestConfig` from
  `vitest.shared.ts`. Also add the correct `scope:*` / `type:*` tags so
  `@nx/enforce-module-boundaries` applies.

Cross-folder imports inside `libs/infra/src/` are blocked by `libs-groups/no-cross-context-imports`
unless you add the edge. A project adds it to `infraEdges` in
`tools/generators/src/eslint-rules/project.map.mjs`. The boilerplate itself adds it to
`INFRA_EDGES_OF_BOILERPLATE` in `context-edges.map.mjs`. Targets run on the group project: `pnpm nx run infra:typecheck` and `pnpm nx test infra` (append `-- integration` for
the integration lane).

## After Generating

1. **Add Prisma model** to `prisma/schema.prisma` (the scaffold's port and adapter assume it)
2. **Add the table to `init`**: run `pnpm db:migrate --create-only --name add-products`, then fold the SQL into `20260501000000_init`. If your project froze `init`, keep the new migration and do not fold it. Refer to [Database Migrations](deployment.md#database-migrations). If the table is tenant-owned, enable row-level security in the same file, before you apply it. Copy the `stored_files_tenant_isolation` policy. The scaffolded adapter calls `prisma.runTenantScoped()`, which binds the tenant for that policy. Lint fails if a table with an `organizationId` column has no row-level security.
   - **Declare the table owner**: add the model to `tableOwners` in `tools/generators/src/eslint-rules/project.map.mjs`. In the boilerplate itself, use `TABLE_OWNERS` in `table-ownership.map.mjs`. Lint fails until the model has an owner.
   - **Declare an external package**: if an adapter of the context uses an npm package, add it to `contextVendors` in `project.map.mjs`. Refer to [Each file has a declared kind](code-standards.md#each-file-has-a-declared-kind).
   - **Add a `version` column** if a command updates the row after it reads the row. Refer to "Concurrent writes" in `domain-module-anatomy.md`.
3. **Adapt the record type**: adjust `products-repository.port.ts` and the adapter's `create`/`find` shapes to the real columns
4. **Review permissions**: the generator registered `<CTX>_CREATE` and `<CTX>_READ`. Add more actions in `libs/shared/src/lib/permission-catalog/<ctx>.ts` when the surface needs them, and give them to the roles that need them in the same file
5. **Wire into AppModule**: add `ProductsModule` to `apps/api/src/app/app.module.ts` and to `apps/api/src/common/swagger/codegen-app.module.ts`. Then run `pnpm codegen:full`. A parity spec fails if the two lists are different
6. **Run the behaviour suite**: `pnpm nx test modules -- products.integration`. Docker is necessary. Without the filter, the command runs only the unit specs and skips this suite

## Entities and controllers

For a domain entity that throws `DomainException`, and for a controller that dispatches through
`CommandBus` / `QueryBus` with `@ApiCommonErrors` and `@ApiPaginatedResponse`, read these sections of
[Domain Module Anatomy](./domain-module-anatomy.md):

- [`<ctx>.entity.ts` — aggregate roots](./domain-module-anatomy.md#ctxentityts--aggregate-roots)
- [`<ctx>.controller.ts` — HTTP handlers](./domain-module-anatomy.md#ctxcontrollerts--http-handlers)

Register each `@QueryHandler` and `@CommandHandler` in the `providers` array of the module. You do
not need to export them. The `CqrsModule.forRoot()` explorer in each runnable app finds them.

## Testing Pattern

Write a test only for a change that [When to write a test](code-standards.md#when-to-write-a-test) names. The generator writes the first tests of the behaviour suite. A new command or query without a rule of its own needs no new test.

- **Unit tests**: `*.spec.ts` next to a pure rule, such as an entity or a value object. Do not write a unit spec for a handler, a repository or a controller that only forwards to a bus
- **Behaviour suite**: `<ctx>.integration.spec.ts` at the context root. It sends commands and queries through `createModuleHarness()` of `@nestjs-fastify-nx/testing`, with real PostgreSQL. Lint refuses a fake repository. Refer to [Testing](code-standards.md#testing)
- **E2E tests**: add a spec at `apps/api/e2e/products.e2e-spec.ts` only if the context is part of a flow across contexts. Assert on the resource directly
  (`res.body.id`), and on `application/problem+json` for error paths (`res.body.code`, `res.body.errors[]`)

```bash
pnpm nx test modules                         # group unit lane (every context folder)
pnpm nx test modules -- products.integration # one behaviour suite (requires Docker)
pnpm nx test modules -- integration          # group integration lane (requires Docker)
pnpm nx run api:e2e                          # e2e (requires Docker)
```
