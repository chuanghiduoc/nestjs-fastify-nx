# testing

Real PostgreSQL and Redis for integration and e2e suites. A suite does not mock Prisma: mocked tests passed while
real migrations failed.

**Tag**: `scope:testing`. Only `*.spec.ts`, `e2e/**` and `testing/**` import it.

### `createModuleHarness()`

Starts the module of one context with its own migrated database. Use it for each behaviour suite in
`libs/modules`. The context connects as `api_user`, its replica connection refuses writes, and its events go to the
outbox.

```ts
let harness: ModuleHarness<PrismaService>;

beforeAll(async () => {
  harness = await createModuleHarness({ imports: [NotificationsModule], prisma: PrismaService });
});
beforeEach(() => harness.reset());
afterAll(() => harness?.close());
```

| Option      | Use                                                                                       |
| ----------- | ----------------------------------------------------------------------------------------- |
| `imports`   | The modules of the context, and the modules that give the ports that it calls             |
| `prisma`    | The `PrismaService` class                                                                 |
| `role`      | `'worker'` or `'scheduler'` for a module of that app. The default is `'api'`              |
| `replica`   | `'stale'` gives a replica that never receives the writes. Use it to test read-your-writes |
| `overrides` | Replaces a provider outside the process, such as the storage or a queue                   |

| Member                    | Use                                                                                     |
| ------------------------- | --------------------------------------------------------------------------------------- |
| `execute()`, `query()`    | Sends a command or a query through the bus                                              |
| `inOrganization(id, run)` | Runs `run` with the active organization, as a request does                              |
| `asSystem(run)`           | Runs `run` as a job that reads all organizations                                        |
| `owner`                   | The admin connection. Use it only to add rows and to read the result                    |
| `sql(text, values)`       | Runs SQL as the admin                                                                   |
| `storeUser(user)`         | Adds a user row                                                                         |
| `loseRaceTo(winner, run)` | Makes `run` wait for a row lock, then commits `winner`. It fails if `run` does not wait |
| `untilLockWaits(count)`   | Waits until `count` statements wait for a lock                                          |
| `reportedEvents(stream)`  | Reads the outbox events of a stream, such as `'organizations'`                          |
| `reset()`, `close()`      | Deletes all rows. Stops the module and deletes the database                             |

The `winner` of `loseRaceTo()` must write through `harness.owner.writeTarget()`.

### `createTestContainers()`

Starts PostgreSQL and Redis with the images of `docker/compose.yml`, for a suite that boots an app. It returns
`postgres`, `redis` and `teardown()`. `TESTCONTAINERS_REUSE=true` keeps the containers. It does not migrate, so do
this before you boot the app:

1. `deployTestMigrations(databaseUrl)`. Without it, each query fails with `relation does not exist`.
2. `await provisionRuntimeRoles(containers.postgres, databaseName)`, which makes the runtime roles with the grants
   of production.
3. Connect the app with `apiRoleUrl(databaseUrl)`, `workerRoleUrl(databaseUrl)` or
   `schedulerRoleUrl(databaseUrl)`. Use the admin URL only to add rows and to read the result.

A database of `createMigratedTestDatabase()` already has the migrations and the grants.

### `DatabaseCleaner`

`new DatabaseCleaner(databaseUrl).truncateAll()` empties each table and keeps the schema. Pass the admin URL, and
call it in `beforeEach`.
