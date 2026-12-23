# testing

Test infrastructure for integration and e2e suites — Testcontainers harness
for real Postgres + Redis, plus a fast database cleaner.

**Tag**: `scope:testing` — may only be imported from test files
(`*.spec.ts`, `*.test.ts`, `testing/**`, `e2e/**`). The boundary rules apply to
production code, not to these files.

## Public API

```ts
import {
  createTestContainers,
  type TestContainers,
  DatabaseCleaner,
  deployTestMigrations,
} from '@nestjs-fastify-nx/testing';
```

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
