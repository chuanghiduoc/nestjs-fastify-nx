# Start a project from this boilerplate

For a repository that started from this boilerplate and merges later versions of it.

## Declare the parts of your project

Declare them in `tools/generators/src/eslint-rules/project.map.mjs`. The boilerplate never changes this file, so it gives no merge conflict. Do not edit the other files in `eslint-rules/`; correct a wrong rule in the boilerplate.

| Field              | Use it when                                                    | Example                                          |
| ------------------ | -------------------------------------------------------------- | ------------------------------------------------ |
| `contextVendors`   | The adapters of a context use an npm package                   | `{ payments: ['stripe'] }`                       |
| `infraFolders`     | `libs/infra` gets a folder, or a folder uses a new npm package | `{ crypto: [], 'platforms/acme': ['axios'] }`    |
| `packages`         | A kind of file needs a package in every context                | `{ dto: ['validator'] }`                         |
| `adapterRoles`     | An adapter has a new role                                      | `['connector']`                                  |
| `apiFolders`       | `apps/api/src` gets a folder                                   | `['grpc', 'common/tracing']`                     |
| `coreFolders`      | `libs/core/src/lib` gets a folder for a technical port         | `['realtime']`                                   |
| `sharedFiles`      | `libs/shared/src/lib` gets a file                              | `['money', 'calendar/*']`                        |
| `workerApps`       | You add an app that processes queues                           | `['report-worker']`                              |
| `contractEdges`    | A context reads the `contract/` of another context             | `{ billing: ['orders'] }`                        |
| `infraEdges`       | An infra folder imports another infra folder                   | `{ 'platforms/acme': ['redis'] }`                |
| `tableOwners`      | You add a Prisma model                                         | `{ Order: 'modules/orders' }`                    |
| `tablesWithoutRls` | A tenant table cannot have row-level security                  | `{ ApiToken: 'The guard reads it first.' }`      |
| `tableGrants`      | A context reads a table of another owner                       | The same shape as `TABLE_GRANTS`                 |
| `frozenMigrations` | A database with data to keep ran a migration                   | `{ '20260501T0000_init': '<SHA-256 checksum>' }` |

A wildcard that opens all places stops ESLint with an error. Each new entry is a change of the architecture, so protect the file in `CODEOWNERS`:

```
/tools/generators/src/eslint-rules/ @your-architect
```

## Freeze the migrations that a database ran

The boilerplate changes `20260501T0000_init` in place, and Git can merge that change without a conflict. Your repository and your database are then different. Before the first deploy to a database with data to keep:

1. Compute the checksum on a checkout with LF line endings: `sha256sum prisma/migrations/app/20260501T0000_init/ops.json`.
2. Add the name and the checksum to `frozenMigrations`.
3. Run `pnpm check:workspace`. It now accepts new migrations and refuses a change to a frozen one.

After each release, add its migrations to `frozenMigrations`.

## Merge a new version

If your project uses Prisma 7, first read the [upgrade guide of Prisma](https://www.prisma.io/docs/guides/upgrade-prisma-orm/postgresql).

1. Merge the `main` branch of the boilerplate into a branch of your repository.
2. Run `pnpm install`.
3. Run `pnpm check:workspace`. If it reports a frozen migration, restore your file and write the change as a new migration.
4. Run `pnpm lint:all`. If a file has no kind, move it or declare it.
5. Run `pnpm gate`.

## Replace the fake repositories of your contexts

Lint refuses a mock of a project file, a fake repository and a cast to a repository port in `libs/modules`, without exceptions. Replace all of them in the branch of the merge. If a fake imports `paginateNewestFirst()` or `compareNewestFirst()`, which `libs/shared` no longer has, copy them to the `testing/` folder of that context until you delete the fake.

Do one context at a time, with one commit each:

1. Measure the old specs. In `libs/modules`, run `MUTATION_CONTEXT=<ctx> pnpm exec stryker run`. It shows the percentage of injected faults that the specs find, and fails below 75%.
2. Read [Testing](code-standards.md#testing) and an example: `libs/modules/src/terms/terms.integration.spec.ts` (small), or the suites in `libs/modules/src/organizations/` (large).
3. List each result, refusal and event that the old specs test. Skip calls of a fake, and behaviours that [When to write a test](code-standards.md#when-to-write-a-test) does not name.
4. Write `<ctx>.integration.spec.ts` with `createModuleHarness()`, one test for each behaviour. Send commands and queries; do not call a handler or a repository.
5. Delete the fake and its specs. Keep the unit specs of entities, value objects and policies.
6. Measure again. If the percentage is lower, add a test for each missed fault that breaks a rule.
7. If the context moves money or grants access, add it to the `mutation-tests` job of `full-check.yml`.

Do not test row-level security policies, requests without a session or malformed ids again. Two suites of the boilerplate check them for all tables and routes.

## Protect a table that accepts only inserts

`tenant-policies.integration.spec.ts` accepts a table with the tenant policy, or a table that accepts only inserts. Use the second type for a log that the apps write and never read, such as raw webhook deliveries. All its tenant policies are `FOR INSERT`, and the `_system_access` policy admits the scheduler.

Without an `organizationId` column, admit each row:

```sql
ALTER TABLE "webhook_deliveries" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "webhook_deliveries_insert" ON "webhook_deliveries" FOR INSERT WITH CHECK (true);
CREATE POLICY "webhook_deliveries_system_access" ON "webhook_deliveries" TO system_access USING (true) WITH CHECK (true);
```

With an `organizationId` column, the policy must check it, or one organization can write rows for another:

```sql
ALTER TABLE "outgoing_calls" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "outgoing_calls_insert" ON "outgoing_calls" FOR INSERT
  WITH CHECK ("organizationId" IS NULL OR "organizationId" = NULLIF(current_setting('app.current_org_id', true), '')::uuid);
CREATE POLICY "outgoing_calls_system_access" ON "outgoing_calls" TO system_access USING (true) WITH CHECK (true);
```

Write the rows with `createAndCount()`. PostgreSQL refuses an `INSERT` that returns the row, because no policy admits a read.

To correct a production table that has an `organizationId` column and `WITH CHECK (true)`, use two releases:

1. Change the code. Write the rows of each organization in `prisma.runInOrganization()`, and the rows without one in `prisma.runAsSystem()`.
2. Change the policy in a migration.

In one release, the migration runs while the old code still writes. PostgreSQL then refuses its statements, and the rows are lost if the code only logs the error.

## Use a different ORM

Domain files, handlers, listeners and controllers do not know Prisma. Keep them, and replace these parts:

| Part                                                       | What to write                                                                                                                                     |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `prisma-*.repository.ts` and `*.query.ts` in each context  | A repository behind the same port                                                                                                                 |
| `libs/infra/src/database`                                  | The connection, the `TRANSACTION_PORT` provider, and `app.current_org_id` in each tenant transaction. A repository must join the open transaction |
| `libs/infra/src/messaging`                                 | The outbox publisher and the relay                                                                                                                |
| `libs/infra/src/auth` and `authorization`                  | The Better Auth adapter, and the statements that read the session, the membership and the roles                                                   |
| `prisma/`                                                  | The schema and the migrations. Keep the SQL of `init.sql`                                                                                         |
| `apps/api` health and metrics, `apps/scheduler` leadership | The calls to `PrismaService`                                                                                                                      |
| The integration specs and `libs/testing`                   | The seed and the reads of rows. Keep the cases: they check the new repositories                                                                   |
| `tools/generators/src/eslint-rules`                        | The rules that read Prisma types, such as the table owners                                                                                        |

### What was tried

- Drizzle, Kysely, TypeORM and MikroORM each replaced Prisma in the `feature-flags` context. Its integration suite passed without a change.
- Drizzle 0.45 also replaced it in Better Auth, the organization policies, the permission reads and the outbox relay. The infra suites and the e2e suite passed. The other contexts and the outbox publisher stayed on Prisma.

Rules from the trial, for each ORM on `pg`:

- Build it on the `Pool` of `database-client.ts`. The connection, statement and query timeouts, the roles and the shutdown then stay the same. The pool does not limit a transaction: after `BEGIN`, set `transaction_timeout` to `DATABASE_TX_TIMEOUT_MS`.
- Give the Better Auth adapter a client that finds the open transaction on each call, as `scopedClient` does. With the root client, the writes of an organization mutation do not roll back.
- Read the SQLSTATE and the constraint from the `DatabaseError` of `pg` in `database-errors.ts`.
- Move the fake of `outbox-relay.service.spec.ts` from the Prisma client to the `pg` connection.

Two traps of Drizzle 0.45:

- **Do not use its `transaction()` on a pool.** If the rollback fails, it puts the dead connection back in the pool, and the shutdown hangs. Take a connection yourself, and give the error to `release()`.
- **The message of `DrizzleQueryError` contains the parameters**, such as a password hash or a session token. Log its `cause`, not the error.

### What stays

Do not replace PostgreSQL. Row-level security, the triggers, the outbox and the partitions of `audit_logs` need it. Valkey 9 can replace Redis without a code change: change the image in `docker/compose.yml`. The e2e suite passed on it.

## Run the gate in your pipeline

The workflows in `.github/` run only on GitHub. On another host, no check runs until you add a pipeline:

1. Set `defaultBase` in `nx.json` to your integration branch.
2. Run `pnpm gate` for each merge request.
3. In a job with Docker, run `pnpm nx affected -t test -- integration --changed=<base commit>` and `pnpm nx run api:e2e`.
4. Make these jobs mandatory for the merge.
5. Each night, run the commands of the `database-tests` and `mutation-tests` jobs in `.github/workflows/full-check.yml`.
