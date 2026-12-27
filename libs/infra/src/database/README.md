# database

`PrismaService` (the Prisma clients and the transaction context) and the global `DatabaseModule`. The module also
binds `TRANSACTION_PORT` of `libs/core` to `PrismaService`.

**Tag**: `scope:infra`. Only a repository injects `PrismaService`. A handler opens a transaction through
`TRANSACTION_PORT`.

## Repository accessors

Lint refuses a query through `prisma.db` or `prisma.dbRead` outside this folder.

| Accessor                                | Use                                                                                   |
| --------------------------------------- | ------------------------------------------------------------------------------------- |
| `writeTarget()`                         | Writes, and reads that can follow a write of the same request. Primary                |
| `readTarget()`                          | Lists that tolerate lag. The replica, or the primary without `DATABASE_REPLICA_URL`   |
| `runTenantScoped(fn, { readOnly })`     | A table with row-level security. Binds the organization in scope                      |
| `withTenantContext(fn, { readOnly? })`  | The same, but it also refuses system work                                             |
| `transaction(fn)`                       | Opens a transaction. The accessors above join it. A nested call throws                |
| `runInOrganization(organizationId, fn)` | Declares the organization of a job or a listener. It overrides the one of the request |
| `runAsSystem(fn)`                       | Declares work of no organization                                                      |

- `runTenantScoped` throws `organization_context_required` if there is no organization and no declared system
  work.
- `runAsSystem` does not bypass row-level security. Under a `NOBYPASSRLS` role, the database hides tenant rows.
- A transaction belongs to one organization. Work for another organization inside it throws.

## Lifecycle

`PrismaService` disconnects in `onApplicationShutdown`, after the servers stop. Do not move this to
`onModuleDestroy`: requests in progress would then fail with 500 at each deploy.

## Contract

`pnpm db:generate` writes `contract.json` and `contract.d.ts` from `prisma/contract.prisma` to
`libs/infra/src/database/generated/prisma`. `pnpm install` also does this. Git ignores the folder.
