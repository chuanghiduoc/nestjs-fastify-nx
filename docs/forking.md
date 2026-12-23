# Start a project from this boilerplate

Use this guide if your repository started from this boilerplate and you want to merge later versions of it.

## Declare the parts of your project

Edit `tools/generators/src/eslint-rules/project.map.mjs` for each of these declarations. The boilerplate does not change this file, so a merge gives no conflict there. Do not edit the other files in `eslint-rules/`. If one of their rules is wrong, correct it in the boilerplate.

| Field              | Use it when                                                      | Example                                           |
| ------------------ | ---------------------------------------------------------------- | ------------------------------------------------- |
| `contextVendors`   | The adapters of a context use an npm package                     | `{ payments: ['stripe'] }`                        |
| `infraFolders`     | `libs/infra` gets a folder, or a folder uses a new npm package   | `{ crypto: [], 'platforms/acme': ['axios'] }`     |
| `packages`         | A kind of file needs a package in every context                  | `{ dto: ['validator'] }`                          |
| `adapterRoles`     | An adapter has a role that is not in the list of the boilerplate | `['connector']`                                   |
| `apiFolders`       | `apps/api/src` gets a folder, for example a new inbound protocol | `['grpc', 'common/tracing']`                      |
| `coreFolders`      | `libs/core/src/lib` gets a folder for a technical port           | `['realtime']`                                    |
| `sharedFiles`      | `libs/shared/src/lib` gets a file                                | `['money', 'calendar/*']`                         |
| `workerApps`       | You add an app that processes queues                             | `['report-worker']`                               |
| `contractEdges`    | A context reads the `contract/` of another context               | `{ billing: ['orders'] }`                         |
| `infraEdges`       | An infra folder imports another infra folder                     | `{ 'platforms/acme': ['redis'] }`                 |
| `tableOwners`      | You add a Prisma model                                           | `{ Order: 'modules/orders' }`                     |
| `tablesWithoutRls` | A tenant table cannot have row-level security                    | `{ ApiToken: 'The guard reads it first.' }`       |
| `tableGrants`      | A context reads a table of another owner                         | The same shape as `TABLE_GRANTS`                  |
| `frozenMigrations` | A database with data to keep ran a migration                     | `{ '20260501000000_init': '<SHA-256 checksum>' }` |

A new entry opens one place. A wildcard that opens all places stops ESLint with an error. In a review, read each change of this file as a change of the architecture.

Protect the file in `CODEOWNERS`, so that one person approves each new entry:

```
/tools/generators/src/eslint-rules/ @your-architect
```

## Freeze the migrations that a database ran

The boilerplate changes its one migration, `20260501000000_init`. Git can merge that change without a conflict. Then your repository and your database are different, and `prisma migrate deploy` does not report it.

Before the first deploy to a database with data to keep:

1. Read the checksum of the migration: `SELECT migration_name, checksum FROM _prisma_migrations;`. Without a database, run `sha256sum prisma/migrations/20260501000000_init/migration.sql` on a checkout with LF line endings.
2. Add the name and the checksum to `frozenMigrations`.
3. Run `pnpm check:workspace`. It now accepts new migrations, and it refuses a change to a frozen migration.

After each release, add the migrations of that release to `frozenMigrations`.

## Merge a new version

1. Fetch the boilerplate and merge its `main` branch into a branch of your repository.
2. Run `pnpm install`.
3. Run `pnpm check:workspace`. If it reports a frozen migration, restore your file. Then write the change of the boilerplate as a new migration.
4. Run `pnpm lint:all`. If a file has no kind, move it or declare it.
5. Run `pnpm gate`.

## Run the gate in your pipeline

The workflows in `.github/` run only on GitHub. On another host, no test runs until you add a pipeline. A rule whose check is a spec then has no effect.

1. Set `defaultBase` in `nx.json` to your integration branch. The git hooks and the scripts use it.
2. Run `pnpm gate` in the pipeline of each merge request. It does the workspace checks, the format check, lint, typecheck, unit tests and build of the affected projects.
3. Run `pnpm nx run api:e2e` and the integration specs in a job that can start Docker containers.
4. Make each of these jobs mandatory for the merge.
