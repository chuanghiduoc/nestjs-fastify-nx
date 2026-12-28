# Creating a New Module

For the purpose of each file, read [Domain Module Anatomy](./domain-module-anatomy.md).

## Quick Start

```bash
pnpm gen:module products             # libs/modules/src/products/, a folder in the group
pnpm gen:composition billing-report  # libs/composition/billing-report, an Nx project
```

The name is kebab-case. A folder module needs no install and no entry in `package.json`: the `./*` export
of `libs/modules/package.json` resolves `@nestjs-fastify-nx/modules/products`.

`gen:module` also declares the permissions:

- `libs/shared/src/lib/permission-catalog/products.ts` has the type `products`, the actions `read` and
  `create`, and the scope `organization`. `PERMISSIONS.PRODUCTS_READ` and `PERMISSIONS.PRODUCTS_CREATE`
  come from this file.
- `index.ts` in the same folder gets one line. `.gitattributes` merges the lines of two branches.

The controller guards each route with `@RequirePermission()`. Only `owner` and `admin` hold the new
permissions. If the catalog already holds the resource, the generator stops and changes nothing.

## Generated Structure (leaf)

```
libs/modules/src/products/
├── products.module.ts              # wiring
├── index.ts                        # barrel: module, command, query, result types
├── products.controller.ts          # routes
├── products.dto.ts                 # request and response DTOs
├── create-products.ts              # command + handler
├── list-products.ts                # query + handler
├── products-repository.port.ts     # repository port + record type
├── prisma-products.repository.ts   # Prisma adapter
└── products.integration.spec.ts    # behaviour suite with real PostgreSQL
```

The module does not typecheck until the `Products` model exists.

## After Generating

1. **Add the model** to `prisma/contract.prisma`.
   - If the table has an `organizationId` column, add `@@rls` and copy the policy blocks
     `stored_files_tenant_isolation` and `stored_files_system_access`. Lint fails if such a table has no
     row-level security.
   - If a command updates a row after it reads the row, add a `version` column. Read
     [Concurrent writes](./domain-module-anatomy.md#concurrent-writes).
2. **Update the migration**: `pnpm db:fold-init`. If your project froze `init`, run
   `pnpm db:plan --name add-products --from <last migration>`. Read [Database Migrations](deployment.md#database-migrations).
3. **Declare the table owner** in `tableOwners` of `tools/generators/src/eslint-rules/project.map.mjs`. In
   the boilerplate itself, use `TABLE_OWNERS` in `table-ownership.map.mjs`. Lint fails without an owner.
4. **Import `ProductsModule`** in `apps/api/src/app/app.module.ts` and in
   `apps/api/src/common/swagger/codegen-app.module.ts`. A parity spec compares the two lists. Then run
   `pnpm codegen:full`.
5. **Replace the example** fields and operations in the port, the adapter, the DTOs and the suite.
6. **Review the permissions** in the catalog file. Add the actions that you need, and give them to other
   roles with `roles: { member: ['read'] }`.
7. **Declare external packages**: if an adapter uses an npm package, add it to `contextVendors` in
   `project.map.mjs`. Read
   [Each file has a declared kind](code-standards.md#each-file-has-a-declared-kind).
8. **Run the suite**: `pnpm nx test modules -- products.integration`.

## Promoting a leaf to engine

Promotion is a manual move. Add only the subfolders that the context needs, and move the files:

```
libs/modules/src/products/
├── products.module.ts, index.ts, *.integration.spec.ts   # stay at the root
├── products-listeners.module.ts                          # required with a listener
├── contract/                                             # event schemas and ports for other contexts
├── domain/          entities/ value-objects/ ports/
├── application/     commands/ queries/ listeners/ ports/ dto/
├── infrastructure/  repositories/ dispatchers/
├── presentation/    controllers/ dto/
└── testing/         # row builders, fakes of external services
```

Import the listeners module in `apps/scheduler`. Examples: `users`, `organizations`, `upload`.

## Removing a module

```bash
pnpm rm:module products
pnpm rm:project composition-billing-report
```

`rm:module` deletes the folder and lists what remains: imports, permissions, table owners and declared
edges. Remove each one, then run `pnpm gate`.

## Composition Variant

| Use `modules` (folder)                    | Use `composition` (project)                  |
| ----------------------------------------- | -------------------------------------------- |
| One bounded context                       | Combines two or more contexts                |
| Owns its Prisma model                     | Owns no data                                 |
| Another context imports only its contract | Imports contexts. A context never imports it |

`pnpm gen:composition billing-report` makes the project `composition-billing-report` with the tag
`scope:composition` and the import path `@nestjs-fastify-nx/composition-billing-report`. It registers a
`BILLING_REPORT_READ` permission for the example route, and runs `nx sync` and `pnpm install`, because a new
package needs its workspace link.

If a context needs another context, do not import it. Read
[How two contexts communicate](code-standards.md#how-two-contexts-communicate).

## Targets

A folder module has no targets of its own: `typecheck`, `lint` and `test` run on the `modules` project.
Nx infers the targets of a composition project from its config files. Libraries have no `build` target,
because webpack bundles their source into the apps.

## Infrastructure & generic libraries

There is no `gen:infra`. To add an adapter:

1. Copy the closest folder of `libs/infra/src/`, for example `redis`.
2. Add its `./<folder>` entry to `exports` in `libs/infra/package.json`.
3. If it imports another infra folder, add the edge to `infraEdges` in `project.map.mjs`. In the boilerplate
   itself, use `INFRA_EDGES_OF_BOILERPLATE` in `context-edges.map.mjs`.
4. Run `pnpm nx run infra:typecheck` and `pnpm nx test infra`. Add `-- integration` for the integration
   lane.

`pnpm gen:lib` and `pnpm gen:app` call the default Nx generators, and their output does not match this
repository. Delete the explicit targets, replace the vitest config with `defineVitestConfig` from
`vitest.shared.ts`, and add the `scope:*` and `type:*` tags.

## Testing Pattern

A new command or query without a rule of its own needs no test. Read
[When to write a test](code-standards.md#when-to-write-a-test).

```bash
pnpm nx test modules                            # unit specs only
pnpm nx test modules -- products.integration    # one behaviour suite (Docker)
pnpm nx test modules -- integration             # all behaviour suites (Docker)
VITEST_LANE=all pnpm nx test modules -- src/products/   # all specs of one context (Docker)
pnpm nx run api:e2e                             # e2e (Docker)
```

Without a filter, the command skips the behaviour suites. Add an e2e spec
(`apps/api/e2e/products.e2e-spec.ts`) only for a flow across contexts.
