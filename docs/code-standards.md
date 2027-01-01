# Code Standards

This document is the authority for the code in this repository.

**A rule has no exception.** If code and this document disagree, correct the code. If a rule is wrong, change this document, the lint rule and the code in one change. Do not add a list of exempt files.

- ESLint applies most rules in the editor, in the pre-commit hook and in CI.
- `pnpm check:workspace` applies the rules that need the full repository, before a push and in CI.
- ESLint ignores each `eslint-disable`. `@ts-ignore` and `@ts-expect-error` are errors.

## Architecture Rules

A context is a folder in `libs/modules/src/`.

| #   | Rule                                                                                                                                      | Check                                                          |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| 1   | A context publishes its barrel and its `contract/`. All other files are private. A repository is always private                           | `libs-groups/no-cross-context-imports`, `no-restricted-syntax` |
| 2   | A dependency between two contexts is declared, and the dependencies contain no cycle                                                      | `CONTRACT_EDGES` and its spec                                  |
| 3   | Only the owner of a table writes it. No grant can permit a write                                                                          | `libs-groups/prisma-table-ownership`                           |
| 4   | A read of a table of another owner is declared, with a reason and a test                                                                  | `TABLE_GRANTS` and its spec                                    |
| 5   | Contexts communicate through domain events. A caller that needs the result immediately calls a port in the owner's `contract/`            | `CONTRACT_EDGES`                                               |
| 6   | An event goes to the outbox in the transaction of the state change. Each listener is idempotent                                           | `OutboxPublisher` throws outside a transaction                 |
| 7   | A business rule stays in the context that owns its data. `libs/infra` holds adapters. An app wires modules and starts scheduled work      | Review                                                         |
| 8   | If an invariant must hold at commit for rows of two owners, a database constraint or trigger keeps it. The application does not repeat it | Integration specs, review                                      |

Sources: [NestJS modules](https://docs.nestjs.com/modules), [Spring Modulith](https://docs.spring.io/spring-modulith/reference/fundamentals.html), [modular-monolith-with-ddd](https://github.com/kgrzybek/modular-monolith-with-ddd). Rules 4, 5 and 8 are decisions of this project.

### Each file has a declared kind

`tools/generators/src/eslint-rules/file-kinds.map.mjs` lists each kind of file, its path and the imports that it can use. ESLint refuses all other files and imports.

| Lint refuses                                                        | Do this                                                                                                                        |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| A file (`architecture/known-file`)                                  | Move the code to a kind that exists. For a new folder, declare it in `project.map.mjs`                                         |
| An npm package (`boundaries/dependencies`)                          | Write a port and an adapter in `infrastructure/`. Declare the package in `contextVendors`                                      |
| An import of the `contract/` of another context                     | Add the edge to `contractEdges` in `project.map.mjs`                                                                           |
| An import of another layer, or of a private file of another context | Change the design. No declaration permits it                                                                                   |
| A runtime global such as `process` or `setInterval` (`no-undef`)    | Use `stringEnv()`, `positiveIntEnv()` or `boolEnv()` for the environment, a task for a schedule, an adapter for a network call |

A file in `infrastructure/` has the name `<name>.<role>.ts`. The roles are `adapter`, `client`, `dispatcher`, `factory`, `mapper`, `provider`, `query`, `repository`, `schema` and `where`.

A project that started from this boilerplate declares its own data in `project.map.mjs`: read [forking.md](./forking.md).

### Lock, decide, write

When rows must stay locked until the write, keep the decision out of the repository:

1. The handler injects `TRANSACTION_PORT` from `libs/core` and opens `transaction()`, or `runInOrganization()` for a tenant scope.
2. A method of the repository port locks the rows and returns them as an entity.
3. The entity decides, and throws `DomainException` to refuse.
4. A second method of the port writes the result.

For a job of an organization, the processor puts the `organizationId` in the command, and the handler opens the scope.

### How two contexts communicate

| Need                                                  | Use                                                     |
| ----------------------------------------------------- | ------------------------------------------------------- |
| B reacts after A completes its work                   | A domain event                                          |
| A needs data or a decision from B during its own work | A port in the `contract/` of B, with a declared edge    |
| One endpoint shows data from A and B                  | `libs/composition`                                      |
| A and B need each other                               | A port in one direction, a domain event in the other    |
| Better Auth or a guard needs a business decision      | `AuthPolicies` in `infra/auth`, which a context fulfils |
| A job runs on a schedule                              | A command of the owner. The scheduler dispatches it     |
| Every context needs a technical capability            | A port in `libs/core` with an adapter in `libs/infra`   |

For the dependency matrix, read [Module Boundary Rules](./architecture.md#module-boundary-rules).

### What the outbox is for

The [outbox](https://microservices.io/patterns/data/transactional-outbox.html) has one task: the state change and the record of its event commit together, or neither commits. No broker does this, because a broker does not take part in the PostgreSQL transaction.

**The outbox is not a queue.** It is a transfer point. A queue does the work.

```text
state change + event row   →  relay  →  listener  →  a short write in its own context
(one transaction)                                 →  a BullMQ job  →  worker  →  mail, HTTP, storage
```

- One leader runs 8 listeners at a time (`OUTBOX_DISPATCH_CONCURRENCY`). A listener that waits for mail or HTTP holds a slot for up to 30 seconds and delays all contexts. More scheduler replicas do not help.
- `redis-queue` uses `appendfsync everysec`, so a hard stop of Redis can lose the jobs of the last second. To prevent this at the cost of a disk wait on each write, set `appendfsync always` in `docker/compose.yml`.

You use the outbox as a queue if:

- You publish an event without a state change. Add a job.
- Code other than the relay reads `outbox_events` to find work. Subscribe a listener.
- A listener calls HTTP, mail or storage. It must add a job.
- The event name is an instruction, such as `emails.send_welcome`. Name the fact: `users.registered`.
- You need a delay, a priority, a rate limit or progress. Use the options of the job.
- A screen or a report reads old events. Read `audit_logs`: a processed event is deleted after 7 days.

### Outbox or queue

| Situation                                                              | Use                                                                                  |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Another context must know about a committed change                     | The outbox                                                                           |
| A committed change starts slow work that must not be lost              | The outbox. The listener adds a job with a fixed `jobId`                             |
| The row itself records the pending work, such as a file in `VERIFYING` | A job after the commit, through a dispatcher. A scheduled command repeats stuck rows |
| The caller can repeat the request at no cost, such as a password reset | A job, through a dispatcher. If the queue refuses it, the caller gets the error      |

BullMQ ignores `queue.add()` when a job with the same `jobId` exists, also a failed one. To run the work again, call `enqueueUnlessPending()` from `@nestjs-fastify-nx/infra/redis`: it keeps a pending job, and runs a finished job again if `rerunAfter` contains its state.

### BullMQ, RabbitMQ or Kafka

**This project uses BullMQ.** The contexts share one database and one deploy, so a broker adds cost and no benefit. If the outbox is slow, first measure `outbox_lag_seconds` and make the listeners short. BullMQ needs Redis with append-only persistence and `noeviction`.

Change the decision only for one of these reasons:

- **[RabbitMQ](https://www.rabbitmq.com/docs/reliability):** several separate services need the same messages with different routes. Another language is not a reason: BullMQ has clients for Python, Go, .NET, Elixir and Rust.
- **[Kafka](https://kafka.apache.org/42/design/design/):** several consumers must read the event history again from the start, or a data platform needs the stream. It costs the most to operate.

**Keep the outbox in each case.** The relay publishes to the broker, or [Debezium](https://debezium.io/documentation/reference/stable/transformations/outbox-event-router.html) reads `outbox_events` from the write-ahead log. The PostgreSQL backend of BullMQ 6 does not replace it: no documented job joins the application transaction. All these products can deliver a message two times, so each consumer stays idempotent. Read [scaling-to-services.md](./scaling-to-services.md).

### When to declare a read

Declare a read in `TABLE_GRANTS` only in these two cases. In all other cases, use a port or an event.

- **A guard resolves the caller.** `BetterAuthGuard` and `PostgresPbacAdapter` read the membership and the role before a context has control.
- **One SQL statement must join, filter or sort across two tables.** Examples: the member list searches by name or email, and the orphan sweep finds files without an organization.

### What lint cannot see

- **Triggers.** `members_owner_retained` deletes the pending invitations and revokes the API keys when the last member leaves. With an event, a key stays valid until the relay delivers it (rule 8).
- **The issuer of an API key.** `api_keys_issuer_is_member` reads `members` on insert and locks the row until the commit. An application check cannot stop a member who leaves at the same time (rule 8).
- **Better Auth.** It writes `users`, `sessions`, `accounts`, `verifications` and the organization tables through its own adapter. Do not write these tables from `infra/auth` with our own code.

## Forbidden

ESLint or a spec refuses each row, except:

- **(workspace)**: `pnpm check:workspace` finds it.
- **(review)**: only a reviewer finds it.

### Layers and contexts

| Do not                                                                                                                          | Do this                                                                                                                 |
| ------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Import the barrel or a file of another context                                                                                  | Import its `contract/` along a declared edge                                                                            |
| Add code to the root of a group, such as `libs/modules/src/index.ts`, or import that root by a relative path                    | Put the code in a folder, so that it has an owner                                                                       |
| Write a table of another owner                                                                                                  | Send a command, or publish an event that the owner handles                                                              |
| Pass a query argument that lint cannot read, such as a filter parameter                                                         | Write the object in the query, a constant or a function that returns it. Or type the parameter with only its own fields |
| Import NestJS, Prisma or an outer layer in `domain/`                                                                            | Define a port in the domain                                                                                             |
| Import `infrastructure/`, `presentation/` or a `prisma-*` file in an operation                                                  | Inject the port                                                                                                         |
| Call an external service outside `infrastructure/`                                                                              | Write an adapter behind a port                                                                                          |
| Import `pg` or `@prisma/*` in a context or a composition lib, except `all`, `and`, `or`, `not` and `param` in an adapter        | Use `PrismaService` in a repository. A separate connection bypasses row-level security and the transaction              |
| Import `ioredis` outside an adapter                                                                                             | Write an adapter behind a port                                                                                          |
| Use a dynamic `import()` outside `apps/api`                                                                                     | Use a static import. The import rules do not read a dynamic one                                                         |
| Inject a handler                                                                                                                | Dispatch through `CommandBus` or `QueryBus`                                                                             |
| Export a handler, a repository or a repository token                                                                            | Export the command, the query and the result type                                                                       |
| Use `export *` in a barrel, or a variable for the `exports` of a module                                                         | Name each export                                                                                                        |
| Add `domain/` or `application/` to a composition lib, or use the database, a queue, the `EventBus` or an external service there | Move the logic to the owner                                                                                             |
| Use `@nestjs/swagger` or `class-validator` outside the presentation layer                                                       | Use pure TypeScript types                                                                                               |
| Put a port with a business noun in `libs/core` (review)                                                                         | Put it in the `contract/` of the owner                                                                                  |
| Put a rule or a constant of one context in `libs/shared` (workspace)                                                            | Put it in the context. Export it from the barrel if an app needs it                                                     |
| Use a queue or the storage in `apps/scheduler`, or a data client in a scheduled task                                            | Dispatch a command of the owner                                                                                         |
| Put `@Cron()` outside `apps/scheduler/src/app/tasks/<name>.task.ts`                                                             | Add a task file. It runs through `LeaderJobRunner`                                                                      |
| Put a business rule in a controller, a guard, a cron task or a module file (review)                                             | Put it in the entity or in the operation                                                                                |

### Data and events

| Do not                                                                                     | Do this                                                                                                                                   |
| ------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Call `queue.add()`, `eventEmitter.emit()` or `EventBus` in an operation                    | Publish through `EVENT_PUBLISHER_PORT`, or inject a dispatcher. A direct call is lost on rollback or reports a failed change              |
| Publish an event outside the callback of `transaction()`                                   | Publish inside it. Outside, the change commits, the publisher throws and the event is lost                                                |
| Query through `prisma.db` or `prisma.dbRead`                                               | Use `writeTarget()`, `readTarget()` or `runTenantScoped()`                                                                                |
| Query a table with row-level security outside `runTenantScoped()`, also through a relation | Use the client that `runTenantScoped()` passes. Outside it, the query returns no row and no error                                         |
| Add a table with an `organizationId` column without row-level security                     | Enable it with a policy in the migration. If a guard reads the table before the tenant is known, state the reason in `TABLES_WITHOUT_RLS` |
| Build a raw SQL statement from parts, or take the SQL tag off the client in a variable     | Write the full statement in one template. For a list, use `= ANY(${ids})`                                                                 |
| Call HTTP, storage, mail or a queue inside a database transaction (review)                 | Call before or after it, or use the outbox                                                                                                |
| Read a row, then write it without a check (review)                                         | Use a `version` column, a conditional `UPDATE` or a lock                                                                                  |
| Use the outbox as a queue                                                                  | Read [What the outbox is for](#what-the-outbox-is-for)                                                                                    |
| Write a listener that fails or repeats its effect on a second delivery (review)            | Use a unique key, an upsert or a fixed `jobId`                                                                                            |
| Add a second migration folder (workspace)                                                  | Run `pnpm db:fold-init`. Read [Database Migrations](deployment.md#database-migrations)                                                    |

### HTTP

| Do not                                                         | Do this                                                                                                     |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Throw an `HttpException` outside the presentation layer        | Throw `DomainException` with a `kind`                                                                       |
| Build an error body or a `{ data, meta }` envelope (review)    | Throw, or return the resource                                                                               |
| Use `ParseUUIDPipe` without a version, or an id without a pipe | `new ParseUUIDPipe({ version: '7' })`                                                                       |
| Read the user from `@Req()`                                    | `@CurrentUser() user: AuthenticatedSession`                                                                 |
| Hide a field with `@Exclude` or `ClassSerializerInterceptor`   | Map to a DTO that does not declare the field                                                                |
| Add a route without a declaration of its callers               | `@RequirePermission()`, `@Roles()`, `@Public()` or `@AnySignedInCaller()`                                   |
| Put `@Roles()` on a tenant endpoint (review)                   | `@RequirePermission()`. `@Roles()` refuses the owner and admits the staff of the provider                   |
| Page with `.cursor()` alone                                    | Add a `lte` or `gte` bound on the sort column. Without it, PostgreSQL reads all the pages before the cursor |
| Use a bare id as a cursor (review)                             | `encodeCursor(sortField, id)`. With a bare id, rows with an equal timestamp repeat or disappear             |
| Return `totalCount: -1`                                        | Omit the field                                                                                              |

### Runtime and names

| Do not                                                                                 | Do this                                                                    |
| -------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| Throw `Error`, `TypeError` or `RangeError` in a context, outside an adapter            | Throw `DomainException` with a `kind`. The others give a generic 500       |
| Query the database in a handler, a listener or an application service                  | Call a repository port. Read [Lock, decide, write](#lock-decide-write)     |
| Use `process`, `setInterval`, `fetch` or `globalThis` in a context, outside an adapter | Use an env reader, a scheduled task or an adapter                          |
| Write the name of a queue or an event as a string                                      | Use `QUEUE_NAMES` and `DOMAIN_EVENTS`. A wrong name fails without an error |
| Add a module, a listener or a queue that no app runs (workspace)                       | Import the module in the app. Add a processor for the queue                |

### Functions and types

| Do not                                                                                                                                          | Do this                                                                                                                                    |
| ----------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Write a function longer than 50 lines or deeper than 3 blocks                                                                                   | Extract a named function. Use guard clauses                                                                                                |
| Write a function or a constructor with more than 4 parameters                                                                                   | Pass one object, or split the class                                                                                                        |
| Add a boolean flag parameter                                                                                                                    | Write two functions, or name the states                                                                                                    |
| Nest a ternary, or assign to a parameter                                                                                                        | Use guard clauses and a new constant                                                                                                       |
| Use `any` or a non-null assertion                                                                                                               | Use `unknown` and narrow it                                                                                                                |
| Leave a promise without `await` or a `catch`                                                                                                    | Await it. For fire-and-forget, use `void` and a `catch` that logs                                                                          |
| Leave a case out of a `switch`                                                                                                                  | Handle each state                                                                                                                          |
| Import a type as a value                                                                                                                        | `import type`                                                                                                                              |
| Use a deprecated API                                                                                                                            | Use its replacement                                                                                                                        |
| Write a regular expression for a UUID, an integer, an ISO date, an email address or a CIDR range (review for an email address and a CIDR range) | Use the `class-validator` decorator or the Nest pipe. In other code: `isPostgresUuid()`, `z.regexes.integer`, `z.iso.date()`, `z.cidrv4()` |
| Suppress a rule or a type error, or add a `TODO`                                                                                                | Correct the code                                                                                                                           |

### Logs and tests

| Do not                                                               | Do this                                                                                                                                                      |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Call `console`                                                       | Use the Nest `Logger`. The migration CLI writes to `process.stdout` and `process.stderr`                                                                     |
| Log the message before the fields                                    | `logger.error({ err }, 'Purge failed')`. Pino drops each argument after the message                                                                          |
| Put the text of an error in a log message                            | Log `{ err }`, or use `safeErrorSummary(err)`. The redaction reads only fields                                                                               |
| Log a token, a key, a password or personal data (review)             | Log the id                                                                                                                                                   |
| Wrap an error only to add context                                    | Log the context as fields, then throw the original. In production, the logger keeps only the `type` and `code`                                               |
| Mock Prisma or a repository in a spec of a context                   | Use `createModuleHarness()`                                                                                                                                  |
| Test that a class forwards, or write a test for each change (review) | Read [When to write a test](#when-to-write-a-test)                                                                                                           |
| Read an environment variable that no env schema declares (workspace) | Declare it in `env.validation.ts` of each app that reads it, or in `env-schema.ts`. Read [What the environment check sees](#what-the-environment-check-sees) |
| Let a spec read a value from the local `.env` (review)               | Set it with `vi.stubEnv()`                                                                                                                                   |

### What the environment check sees

`pnpm check:workspace` reads each literal name in `process.env`, `config.get()`, `config.getOrThrow()`, `intEnv()`, `positiveIntEnv()`, `boolEnv()` and `stringEnv()`. It does not see a name that the code builds at run time: write the full name.

- **A file of an app** can read the names in its `env.validation.ts`, in `env-schema.ts` and in each `<name>-env-schema.ts` of `libs/shared`.
- **A file of a lib** can read the names in any schema. The reviewer makes sure that each app that runs the lib declares the name.
- **Code without an env schema** can read `process.env` directly: the migration CLI, `prisma/seed.mjs`, the tools, a configuration file outside `src/` of a lib, `libs/testing` and `libs/api-client`.

## Common pitfalls

| Symptom                                                | Cause and correction                                                                                                                                           |
| ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Webpack warns `export 'X' was not found`               | A type is imported as a value, and swc puts it in `design:paramtypes`. Use `import type`                                                                       |
| A query on a tenant table returns no rows and no error | No organization is in scope. Use `runTenantScoped()`. In a job, declare `runInOrganization()` or `runAsSystem()`                                               |
| A tenant list is slow for one organization only        | It sorts by a column of another table. Sort by a column of the table that holds `organizationId`, with an index on `(organizationId, createdAt DESC, id DESC)` |
| A row is missing immediately after its write           | The read went to the replica. Use `writeTarget()`                                                                                                              |
| A cron job logs `permission denied for table`          | `scheduler_user` has no grant on it. Read [Runtime credentials](./contributor-gotchas.md#runtime-credentials)                                                  |
| A cron job runs two times at the same time             | `@nestjs/schedule` does not serialize runs. Use `LeaderJobRunner`                                                                                              |
| `CommandHandlerNotFoundException` in one app only      | The `AppModule` of that app does not import the module of the context, or its maintenance module                                                               |
| An outbox row stops after one attempt                  | `DomainException` is permanent by default. Set `permanent: false` only if a later attempt can succeed                                                          |
| An environment variable keeps its default              | A module-level constant reads it before `ConfigModule` loads `.env`. Read it in a constructor or a function                                                    |
| A second email does not arrive                         | An email of the last 30 days has the same `jobId`. Read [Email Job Idempotency](#email-job-idempotency)                                                        |

For dependencies, bootstrap, metrics and rate limits, read [contributor-gotchas.md](./contributor-gotchas.md).

## What only a review can find

- **Money** uses an integer in the smallest unit, or `Decimal`. Never a floating-point number.
- **A retry cannot send a message or a payment two times.** Save the attempt before the call. If the call times out, save the result as unknown, and do not repeat it until a second query shows the result.
- **A list has an upper limit**, in the port and in the query.
- **No state stays in memory between two requests.** Use Redis or the database.
- **A public webhook** checks its signature on the raw body before it does work.
- **A fake adapter cannot run in production.** The module refuses to start.

## Logging

Create a `Logger` from `@nestjs/common` with the name of the class. [nestjs-pino](https://github.com/iamolegga/nestjs-pino) writes the output as JSON with the `X-Request-Id`. Put the fields first and the message second:

```typescript
private readonly logger = new Logger(PurgeDeletedUploadsHandler.name);
this.logger.error({ err, fileId: id }, 'Stored-file retention purge failed');
```

## Error Handling

[error-handling.md](./error-handling.md) owns the rules: which `kind` to throw, the status, the `ERROR_CODES` catalog and the masking of every `5xx`. In addition:

- Translate an expected database condition, for example with `isUniqueViolation()`, at the repository or application boundary. The global filter is only the last defence.
- Never make a client response more verbose to help debugging. Use logs and Sentry with the `requestId`.
- Validate input with `class-validator` decorators on DTOs. `ProblemDetailsValidationPipe` answers `422` with a flat `errors[]` and never echoes the rejected value.

## DTOs

- **Application and presentation DTOs are separate, also when their fields are equal.** A handler returns a pure TypeScript type. A presentation DTO is the HTTP shape.
- `class-validator` belongs only in DTO files. `@nestjs/swagger` belongs only in presentation DTOs and controllers: `<ctx>.dto.ts` and `<ctx>.controller.ts` in a leaf, `presentation/**` in an engine.
- Keep a sensitive column out of a response with a DTO that does not declare it.
- The barrel exports the module, the command and query classes, their result types and the public DTOs. Entities, repositories and handlers stay private.
- A command extends `Command<TResult>` and a query extends `Query<TResult>`, so that `execute()` infers the return type.

## Testing

### When to write a test

Do not write a test for each change. First, name the fault in production that the test can find. If you cannot name one, or if a type, a lint rule or an existing test already finds it, do not write the test.

Write a test for:

- **Money or access**: a rule that moves money or credit, or that grants or revokes access.
- **A business rule with branches**: an invariant, a change of status, a calculation, a limit or a parser.
- **Concurrency**: a lock, a version check, a retry, or an effect that must occur only one time.
- **SQL that has logic**: a trigger, a constraint, raw SQL, or a query with a cursor or a join.
- **A bug in behaviour**: one test that fails without the correction.
- **A read of a table of another owner**: `TABLE_GRANTS` refuses an entry without a spec.

Do not write a test for:

- A create, read, update or delete that has no rule of its own.
- A module, a provider, a controller or a resolver that only forwards.
- A DTO with standard decorators only, or a mapper that only copies fields.
- A configuration value, a constant, a log line or a text.
- A refactor that keeps the behaviour. The existing tests must pass.
- The behaviour of a library or of the framework.

No project has a coverage threshold. Do not add one, and do not write a test only to increase the percentage. Do not delete an existing test as a side effect of a different change.

### How to write a test

Test a behaviour one time, at the lowest level that can show its failure, [through the public API](https://abseil.io/resources/swe-book/html/ch12.html). Test the result, not the calls.

| Level       | Use it for                                                              | Where                                                     |
| ----------- | ----------------------------------------------------------------------- | --------------------------------------------------------- |
| **Unit**    | Pure rules: entities, value objects, policies, parsers                  | `*.spec.ts` next to the source, without a test double     |
| **Context** | Commands, queries and jobs of one context, with real SQL and real rules | `<ctx>.integration.spec.ts`, with `createModuleHarness()` |
| **E2E**     | The main flows across contexts, through HTTP                            | `apps/api/e2e/`, with `createTestApp()`                   |

Two suites check a rule for all contexts. Do not repeat them:

- `libs/infra/src/database/lib/tenant-policies.integration.spec.ts` checks the policy of each table with row-level security: the tenant policy, or a table that [accepts only inserts](forking.md#protect-a-table-that-accepts-only-inserts).
- `apps/api/e2e/security/route-contract.e2e-spec.ts` checks that each protected route refuses a request without a session, and that each id parameter refuses a malformed id.

**A context has one behaviour suite.** It starts the module of the context with a migrated database and connects as the role of the application. It sends commands and queries through the bus, and reads the result through a query or from the table.

- **Do not replace the database.** Lint refuses a mock of a project file, a fake repository and a cast to a repository port in `libs/modules`.
- **Replace only what is outside the process**: give a fake of the storage, the mail server or a queue in `overrides`.
- **Test a race with `loseRaceTo()`**, not with a delay. It holds the row lock until the operation waits for it.
- **Run one suite** with `pnpm nx test modules -- <suite>.integration`, and all the specs of a context with `VITEST_LANE=all pnpm nx test modules -- src/<ctx>/`. Docker is necessary.
- **Split a large suite by feature**, for example `roles.integration.spec.ts` and `teams.integration.spec.ts`.
- **Prove that a test can fail.** For a rule about money or access, write one test for each row of its decision matrix, then break the rule and make sure that the test fails. `MUTATION_CONTEXT=<ctx> pnpm exec stryker run` in `libs/modules` does this for a context. Do not change `libs/modules` while it runs: it writes in the source files.

A pull request runs only the integration specs that import a changed file, or all of them after a change to `prisma/`, `docker/` or `libs/testing/`. The nightly `full-check.yml` runs all the specs. Its `mutation-tests` job fails if the tests find less than 75% of the faults in a listed context: add each context that moves money or grants access.

The API of the harness is in [`libs/testing/README.md`](../libs/testing/README.md#createmoduleharness). For old specs with fake repositories, read [Replace the fake repositories of your contexts](forking.md#replace-the-fake-repositories-of-your-contexts).

## Conventions

- **kebab-case**: file names (`create-user.ts`) and HTTP headers (`X-Request-Id`)
- **PascalCase**: classes (`CreateUserHandler`)
- **camelCase**: functions and JSON keys (`userId`)
- **snake_case**: error `code` values (`duplicate_email`)
- **UPPER_SNAKE**: environment variables (`AUTH_RATE_LIMIT_MAX`)

## Comments

**Zero comments in new code**, including JSDoc and `TODO`. Naming, small functions, explicit types and tests carry the meaning. Put a decision that they cannot express in the relevant guide under `docs/`. Pre-existing comments stay: never remove them as a side effect.

## Email Job Idempotency

`EmailNotificationProcessor` records each successful send in Redis by `job.id` for 30 days, and reuses a deterministic SMTP `Message-ID`. SMTP stays at-least-once: a crash after the server accepts the message and before Redis records it sends it again. The stable `Message-ID` lets a mail client deduplicate that case.

**An email job that reuses a `jobId` within 30 days is dropped without an error.** Select the `jobId` accordingly:

- **Single-fire flows** (welcome email): `${purpose}__${event.eventId}`.
- **Auth emails** (password reset, verification, invitation): `createAuthMailDispatcher()` builds `auth-email__${templateId}__${fingerprint}` from the content. A new token sends again. A retried callback with the same body does not.
- **Other resendable flows** (ops retrigger): include a timestamp or a nonce.
- **Never** `${userId}__${type}` without a timestamp: the second email is dropped.

## HTTP Idempotency & Request Timeout

**Idempotency-Key.** `register-idempotency.ts` covers authenticated mutating `/api/v1/*` requests. The authentication and authorization guards run first, also on a retry. An `onSend` hook captures the response: keep it before `@fastify/compress`.

- The first request takes an atomic `SET NX` lock (Redis cache DB 5). Its 2xx response is replayed byte-for-byte with `Idempotent-Replayed: true`.
- A concurrent duplicate gets `409 idempotency_key_conflict`. A key with a different `method + url + body` gets `422 idempotency_key_mismatch`. A malformed key gets `400 idempotency_key_invalid`.
- `@IdempotentReplay()` from `@nestjs-fastify-nx/contracts` changes the policy of a route:
  - `IDEMPOTENT_REPLAY.WITHHELD`: the response holds a one-time secret and is not stored. A retry after a success gets `409 idempotency_key_consumed` until the record expires. `POST /api/v1/api-keys` uses it.
  - `IDEMPOTENT_REPLAY.DISABLED`: the route ignores the key. `POST /api/v1/upload/presign` and `POST /api/v1/upload/confirm` use it, because their URL expires before the record does. A repeated `confirm` finds the same file through the unique `sourceKey`.
- The scope is the session ID, user ID and active organization, or the API-key ID and organization. A response of one organization is never replayed into another. An anonymous write bypasses the layer.
- It **fails open** on a Redis error.
- A **4xx** releases the lock. A **5xx** (also a `504`) keeps it until its TTL, so a retry gets `409`: the write can be committed already.
- An upload holds a longer lock while it runs. Its 5xx shortens the lock to `IDEMPOTENCY_LOCK_TTL_SECONDS`.
- `IDEMPOTENCY_LOCK_TTL_SECONDS * 1000 > HTTP_REQUEST_TIMEOUT_MS` is validated on boot, so a request that finishes still owns its lock.

> **Do not use `Idempotency-Key` to deduplicate payments or webhooks.** `redis-cache` has no persistent volume, the layer fails open, and an anonymous webhook bypasses it.
> Store the event id of the provider in a PostgreSQL column with a `UNIQUE` constraint, in the transaction of the business write.

**Request timeout.** The global `TimeoutInterceptor` (`HTTP_REQUEST_TIMEOUT_MS`, default 30 s) answers `504 request_timeout`. The handler is not cancelled: its work still completes. WebSocket handlers and auth routes (`reply.hijack()`) are not covered.

## Read Replica Routing

`PrismaService` has two accessors. `writeTarget()` is the primary, or the ambient transaction. `readTarget()` is the replica when configured, otherwise the primary. Lint refuses `prisma.db` and `prisma.dbRead` outside `libs/infra/src/database`, because a direct client leaves the transaction and loses outbox atomicity. Only `createBetterAuth()` receives `prisma.db`.

- A list or an aggregate **SHOULD** use `readTarget()`. The typical lag is 10–50 ms.
- A list or a count that shows a revocation, a cancellation or a read mark **MUST** use `writeTarget()`.
- A single-row lookup that a request may do after its own write **MUST** use `writeTarget()`, or it answers 404.
- An `exists` check before a write may use `readTarget()`: the unique constraint enforces correctness.
- Better Auth, the outbox relay and interactive transactions always use the primary.

## Production Quality

- No half-finished code, temporary solution or hack on main.
- Document each breaking change in `CHANGELOG.md`.
