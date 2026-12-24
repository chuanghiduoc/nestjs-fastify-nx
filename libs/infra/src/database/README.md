# database

Prisma 7 integration for the workspace. Owns `PrismaService` (the single
`PrismaClient` instance, transaction propagation through AsyncLocalStorage) and
the `DatabaseModule` that wires it globally.

**Tag**: `scope:infra` — consumed by feature modules' repository adapters in
`libs/modules/src/*/infrastructure/`.

## Repository accessors

Lint refuses a query through `prisma.db` / `prisma.dbRead` outside this folder. Use:

- `prisma.writeTarget()` — primary, or the ambient interactive transaction when
  one is open. Use it for every write and for point reads a request may perform
  immediately after its own write.
- `prisma.readTarget()` — replica when `DATABASE_REPLICA_URL` is configured,
  otherwise the primary. Use it for list/aggregate reads that tolerate lag.
- `prisma.transaction(fn)` — opens an interactive transaction and propagates it;
  nested calls throw. Inside a transaction, use `prisma.writeTarget()` or
  `prisma.runTenantScoped()`. They join the open transaction.
- `prisma.withTenantContext(fn, { readOnly? })` — binds `app.current_org_id` for
  RLS-guarded tables; fails closed when no organization is in scope.
- `prisma.runTenantScoped(fn, { readOnly })` — the accessor for a repository on
  an RLS-guarded table. It binds the organization in scope. It throws
  `organization_context_required` when the caller has no organization and did
  not declare system work.
- `prisma.runInOrganization(organizationId, fn)` — declares the organization
  for work that has no request, such as a job or an event listener. It has
  priority over the organization of the request.
- `prisma.runAsSystem(fn)` — declares work that belongs to no organization. It
  does not bypass row-level security: under a `NOBYPASSRLS` role the database
  still hides tenant rows.

A transaction belongs to one organization. Work for a different organization
inside that transaction throws.

## Public API

```ts
import {
  DatabaseModule,
  PrismaService,
  type TransactionClient,
  PrismaReplicationLagHealthIndicator,
} from '@nestjs-fastify-nx/infra/database';
```

## Lifecycle

`PrismaService` connects in `onModuleInit` and disconnects in
`onApplicationShutdown` — after the HTTP/WS servers stop accepting work. Moving
the disconnect back to `onModuleDestroy` reintroduces in-flight 500s on every
rolling deploy.

## Driver adapter

Configured with `@prisma/adapter-pg`. Native PostgreSQL 18 features such as
`uuidv7()` work without engine workarounds; the Rust query engine binary is not
shipped. The client is generated into `libs/infra/src/database/generated/prisma`.
