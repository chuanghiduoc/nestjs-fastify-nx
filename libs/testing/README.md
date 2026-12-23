# testing

Test infrastructure for integration and e2e suites — Testcontainers harness
for real Postgres + Redis, plus a fast database cleaner.

**Tag**: `scope:testing` — may only be imported from test files
(`*.spec.ts` and `e2e/**`). The boundary rules apply to production code, not to
these files.

## Public API

```ts
import {
  createModuleHarness,
  type ModuleHarness,
  createTestContainers,
  type TestContainers,
  DatabaseCleaner,
  deployTestMigrations,
} from '@nestjs-fastify-nx/testing';
```

### `createModuleHarness()`

Starts the NestJS module of one context with its own migrated database. Use it for each behaviour
suite in `libs/modules`. The context connects as `api_user`. Its reads use a connection that refuses
writes, as a replica does. Its events go to the outbox, also if `.env` selects the in-process
publisher.

```ts
let harness: ModuleHarness<PrismaService>;

beforeAll(async () => {
  harness = await createModuleHarness({
    imports: [NotificationsModule],
    prisma: PrismaService,
  });
});
beforeEach(() => harness.reset());
afterAll(() => harness?.close());
```

| Option      | Use                                                                                       |
| ----------- | ----------------------------------------------------------------------------------------- |
| `imports`   | The modules of the context, and the modules that give the ports that it calls             |
| `prisma`    | The `PrismaService` class                                                                 |
| `role`      | `'worker'` or `'scheduler'` for a module that runs in that app. The default is `'api'`    |
| `replica`   | `'stale'` gives a replica that never receives the writes. Use it to test read-your-writes |
| `overrides` | Replaces a provider that is outside the process, for example the storage or a queue       |

| Member                    | Use                                                                                     |
| ------------------------- | --------------------------------------------------------------------------------------- |
| `execute()`, `query()`    | Sends a command or a query through the bus                                              |
| `inOrganization(id, run)` | Runs `run` with the active organization, as a request does                              |
| `asSystem(run)`           | Runs `run` as a job that reads all organizations                                        |
| `owner`                   | The admin connection. Use it only to add rows and to read the result                    |
| `loseRaceTo(winner, run)` | Makes `run` wait for a row lock, then commits `winner`. It fails if `run` does not wait |
| `untilLockWaits(count)`   | Waits until `count` statements wait for a lock                                          |
| `reportedEvents(stream)`  | Reads the events in the outbox, for example of the stream `'organizations'`             |
| `reset()`, `close()`      | Deletes all the rows. Stops the module and deletes the database                         |

The `winner` of `loseRaceTo()` must write through `harness.owner.writeTarget()`.

### `createTestContainers()`

Starts ephemeral Postgres and Redis containers with the images of `docker/compose.yml`. It returns the two started
containers plus a `teardown()` hook. It does **not** migrate — call
`deployTestMigrations(databaseUrl)` yourself once the URL is known, or every
query fails with `relation does not exist`. After the migrations, call
`provisionRuntimeRoles(containers.postgres, databaseName)`. It creates the runtime roles with the
grants of production. Connect the application with `apiRoleUrl(databaseUrl)`. Use it in `beforeAll`; tear down in
`afterAll`.

The containers start concurrently; if one fails the started one is stopped before the error is rethrown
to start — a `Promise.all` would leave the survivor running with no handle left
to stop it.

```ts
const containers = await createTestContainers();
const databaseUrl = containers.postgres.getConnectionUri();

process.env.DATABASE_URL = databaseUrl;
process.env.REDIS_CACHE_HOST = containers.redis.getHost();
process.env.REDIS_CACHE_PORT = String(containers.redis.getFirstMappedPort());

deployTestMigrations(databaseUrl);
// ... boot the Nest test module ...
await containers.teardown();
```

### `apiRoleUrl(databaseUrl)`, `workerRoleUrl(databaseUrl)`, `schedulerRoleUrl(databaseUrl)`

Each returns the URL of the same database for `api_user`, `worker_user` or `scheduler_user`. The integration setup runs
`docker/postgres/provision-runtime-roles.sh` on the template database, so a database of
`createMigratedTestDatabase()` has the same table grants as production. Use this URL for the code
under test, and the admin URL to add rows and to read the result.

### `DatabaseCleaner`

Truncates every table between tests without dropping the schema — orders of
magnitude faster than re-running migrations. Use it in `beforeEach` to
guarantee test isolation:

```ts
const cleaner = new DatabaseCleaner(prismaService);
beforeEach(() => cleaner.truncateAll());
```

## When NOT to mock

Integration and e2e tests in this repo run against the real DB on purpose.
Mocking Prisma was tried and rejected — mocked tests passed while real
migrations failed in production. If a test needs the database, use
Testcontainers via this lib.
