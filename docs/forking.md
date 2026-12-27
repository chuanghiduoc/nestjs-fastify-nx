# Start a project from this boilerplate

Use this guide if your repository started from this boilerplate and you want to merge later versions of it.

## Declare the parts of your project

Edit `tools/generators/src/eslint-rules/project.map.mjs` for each of these declarations. The boilerplate does not change this file, so a merge gives no conflict there. Do not edit the other files in `eslint-rules/`. If one of their rules is wrong, correct it in the boilerplate.

| Field              | Use it when                                                      | Example                                          |
| ------------------ | ---------------------------------------------------------------- | ------------------------------------------------ |
| `contextVendors`   | The adapters of a context use an npm package                     | `{ payments: ['stripe'] }`                       |
| `infraFolders`     | `libs/infra` gets a folder, or a folder uses a new npm package   | `{ crypto: [], 'platforms/acme': ['axios'] }`    |
| `packages`         | A kind of file needs a package in every context                  | `{ dto: ['validator'] }`                         |
| `adapterRoles`     | An adapter has a role that is not in the list of the boilerplate | `['connector']`                                  |
| `apiFolders`       | `apps/api/src` gets a folder, for example a new inbound protocol | `['grpc', 'common/tracing']`                     |
| `coreFolders`      | `libs/core/src/lib` gets a folder for a technical port           | `['realtime']`                                   |
| `sharedFiles`      | `libs/shared/src/lib` gets a file                                | `['money', 'calendar/*']`                        |
| `workerApps`       | You add an app that processes queues                             | `['report-worker']`                              |
| `contractEdges`    | A context reads the `contract/` of another context               | `{ billing: ['orders'] }`                        |
| `infraEdges`       | An infra folder imports another infra folder                     | `{ 'platforms/acme': ['redis'] }`                |
| `tableOwners`      | You add a Prisma model                                           | `{ Order: 'modules/orders' }`                    |
| `tablesWithoutRls` | A tenant table cannot have row-level security                    | `{ ApiToken: 'The guard reads it first.' }`      |
| `tableGrants`      | A context reads a table of another owner                         | The same shape as `TABLE_GRANTS`                 |
| `frozenMigrations` | A database with data to keep ran a migration                     | `{ '20260501T0000_init': '<SHA-256 checksum>' }` |

A new entry opens one place. A wildcard that opens all places stops ESLint with an error. In a review, read each change of this file as a change of the architecture.

Protect the file in `CODEOWNERS`, so that one person approves each new entry:

```
/tools/generators/src/eslint-rules/ @your-architect
```

## Freeze the migrations that a database ran

The boilerplate changes its one migration, `20260501T0000_init`. Git can merge that change without a conflict. Then your repository and your database are different, and `prisma db migrate` stops or does not see the change.

Before the first deploy to a database with data to keep:

1. Compute the checksum of the migration: `sha256sum prisma/migrations/app/20260501T0000_init/ops.json` on a checkout with LF line endings.
2. Add the name and the checksum to `frozenMigrations`.
3. Run `pnpm check:workspace`. It now accepts new migrations, and it refuses a change to a frozen migration.

After each release, add the migrations of that release to `frozenMigrations`.

## Merge a new version

If your project uses Prisma 7, first read the [upgrade guide of Prisma](https://www.prisma.io/docs/guides/upgrade-prisma-orm/postgresql).

1. Fetch the boilerplate and merge its `main` branch into a branch of your repository.
2. Run `pnpm install`.
3. Run `pnpm check:workspace`. If it reports a frozen migration, restore your file. Then write the change of the boilerplate as a new migration.
4. Run `pnpm lint:all`. If a file has no kind, move it or declare it.
5. Run `pnpm gate`.

## Replace the fake repositories of your contexts

Lint refuses a mock of a project file, a fake repository and a cast to a repository port in `libs/modules`. If your contexts have such specs, `pnpm lint:all` reports them after the merge. The rule has no list of exceptions, so replace all of them in the branch of the merge.

The boilerplate removed `paginateNewestFirst()` and `compareNewestFirst()` from `libs/shared`, because only fakes used them. If a fake of yours imports them, move them to the `testing/` folder of that context until you delete the fake.

Do these steps for one context at a time, with one commit for each context:

1. Measure the old specs. In `libs/modules`, run `MUTATION_CONTEXT=<ctx> pnpm exec stryker run`. It breaks the code of the context and shows the percentage of the faults that the specs find. The command fails below 75%, but it still shows the percentage.
2. Read [Testing](code-standards.md#testing). Then read `libs/modules/src/terms/terms.integration.spec.ts` for a small context, or the suites in `libs/modules/src/organizations/` for a large context.
3. List the behaviours that the old specs test: each result, each refusal and each event. Ignore a test that only checks a call of a fake, and a behaviour that [When to write a test](code-standards.md#when-to-write-a-test) does not name.
4. Write `<ctx>.integration.spec.ts` with `createModuleHarness()`, one test for each behaviour. Send commands and queries. Do not call a handler or a repository.
5. Delete the fake repository and the specs that use it. Keep the unit specs of the entities, the value objects and the policies.
6. Measure again. If the percentage is lower, read the faults that the new suite does not find. Add a test for each fault that breaks a rule.
7. If the context moves money or grants access, add it to the `mutation-tests` job of `full-check.yml`.

Do not write again the tests of a row-level security policy, of a request without a session or of a malformed id. Two suites of the boilerplate check your tables and your routes for these.

## Protect a table that accepts only inserts

`tenant-policies.integration.spec.ts` accepts two types of table with row-level security: a table with the tenant policy, and a table that accepts only inserts. Use the second type for a log that the apps write and do not read, for example the raw deliveries of a webhook. All its policies are `FOR INSERT`, so `api_user` and `worker_user` cannot read, change or delete a row.

If the table has no `organizationId` column, admit each row:

```sql
ALTER TABLE "webhook_deliveries" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "webhook_deliveries_insert" ON "webhook_deliveries" FOR INSERT WITH CHECK (true);
```

If the table has an `organizationId` column, the policy must check it. With `WITH CHECK (true)`, a session of one organization can write a row for a different organization, and the spec reports the table.

```sql
ALTER TABLE "outgoing_calls" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "outgoing_calls_insert" ON "outgoing_calls" FOR INSERT
  WITH CHECK ("organizationId" IS NULL OR "organizationId" = NULLIF(current_setting('app.current_org_id', true), '')::uuid);
```

Write the rows with `createAndCount()`. PostgreSQL refuses an `INSERT` that returns the row, because no policy admits a read.

If a table in production has the policy `WITH CHECK (true)` and an `organizationId` column, use two releases:

1. Release the change of the code that writes the rows. Group the rows by organization, and write each group in `prisma.runInOrganization()`. Write the rows without an organization in `prisma.runAsSystem()`.
2. In the next release, change the policy in a migration.

Do not put the two changes in one release. The migration runs before the new version of the apps starts. PostgreSQL then refuses the full statement of the old version if one of its rows has an organization. If that code only logs the error, the rows are lost.

## Use a different ORM

Domain files, handlers, listeners and controllers do not know Prisma. Lint refuses the import. Keep them, and replace these parts:

| Part                                                       | What to write                                                                                                                                                      |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `prisma-*.repository.ts` and `*.query.ts` in each context  | A repository with the new ORM behind the same port                                                                                                                 |
| `libs/infra/src/database`                                  | The connection, the `TRANSACTION_PORT` provider, and `app.current_org_id` in each tenant transaction. A repository must join the transaction that a handler opened |
| `libs/infra/src/messaging`                                 | The outbox publisher and the relay                                                                                                                                 |
| `libs/infra/src/auth` and `authorization`                  | The Better Auth adapter of the new ORM, and the statements that read the session, the membership and the roles                                                     |
| `prisma/`                                                  | The schema and the migrations. Keep the SQL of `init.sql`                                                                                                          |
| `apps/api` health and metrics, `apps/scheduler` leadership | The calls to `PrismaService`                                                                                                                                       |
| The integration specs and `libs/testing`                   | The seed and the reads of rows. Keep the cases: they tell you if the new repository is correct                                                                     |
| The lint rules about Prisma                                | The rules in `tools/generators/src/eslint-rules` that read Prisma types, for example the table owners                                                              |

Do not replace PostgreSQL. Row-level security, the triggers, the outbox and the partitions of `audit_logs` use it.

## Run the gate in your pipeline

The workflows in `.github/` run only on GitHub. On another host, no test runs until you add a pipeline. A rule whose check is a spec then has no effect.

1. Set `defaultBase` in `nx.json` to your integration branch. The git hooks and the scripts use it.
2. Run `pnpm gate` in the pipeline of each merge request. It does the workspace checks, the format check, lint, typecheck, unit tests and build of the affected projects.
3. In a job that can start Docker containers, run `pnpm nx affected -t test -- integration --changed=<base commit>` and `pnpm nx run api:e2e`. The first command runs only the integration specs that import a changed file.
4. Make each of these jobs mandatory for the merge.
5. Each night, run all the specs with the commands of the `database-tests` and `mutation-tests` jobs in `.github/workflows/full-check.yml`.
