# Code Standards

This document is the authority for the code in this repository.

**A rule has no exception.** If code and this document disagree, correct the code. If a rule is wrong, change this document, the lint rule and the code in one change. Do not add a list of exempt files.

ESLint applies most of these rules in the editor, in the pre-commit hook and in CI. `pnpm check:workspace` applies the rules that need the full repository. It runs before a push and in CI. A comment cannot turn a rule off: ESLint ignores each `eslint-disable`, and `@ts-ignore` and `@ts-expect-error` are errors. A rule with the check "Review" has no tool. The reviewer is responsible for it.

- [Architecture Rules](#architecture-rules), and [each file has a declared kind](#each-file-has-a-declared-kind)
- [What the outbox is for](#what-the-outbox-is-for), and [BullMQ, RabbitMQ or Kafka](#bullmq-rabbitmq-or-kafka)
- [Forbidden](#forbidden)
- [Common pitfalls](#common-pitfalls)
- [What only a review can find](#what-only-a-review-can-find)

## Architecture Rules

A context is a folder in `libs/modules/src/`. The rules come from external sources, not from the existing code.

| #   | Rule                                                                                                                                                   | Source                                                                                                                                        | Check                                                             |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| 1   | A context publishes a small API: its barrel and its `contract/`. All other files are private. A repository is always private.                          | [NestJS](https://docs.nestjs.com/modules), [Spring Modulith](https://docs.spring.io/spring-modulith/reference/fundamentals.html)              | `libs-groups/no-cross-context-imports`, `no-restricted-syntax`    |
| 2   | A dependency between two contexts is declared. The dependencies contain no cycle.                                                                      | [Spring Modulith](https://docs.spring.io/spring-modulith/reference/fundamentals.html)                                                         | `CONTRACT_EDGES` and its spec                                     |
| 3   | Only the owner of a table writes it.                                                                                                                   | [modular-monolith-with-ddd](https://github.com/kgrzybek/modular-monolith-with-ddd)                                                            | `libs-groups/prisma-table-ownership`. No grant can permit a write |
| 4   | A read of a table of another owner is declared, with a reason and a test.                                                                              | Decision of this project. The source of rule 3 permits no read. That is too strict for a guard and for a join while the database is shared.   | `TABLE_GRANTS` and its spec                                       |
| 5   | Contexts communicate through domain events. If the caller needs the result immediately, it calls a port in the `contract/` of the owner.               | Decision of this project. The source of rule 3 permits events only. That is too strict while the contexts share one process and one database. | `CONTRACT_EDGES`                                                  |
| 6   | An event goes to the outbox in the same transaction as the state change. Each listener is idempotent.                                                  | [Transactional outbox](https://microservices.io/patterns/data/transactional-outbox.html)                                                      | `OutboxPublisher` throws outside a transaction. Integration specs |
| 7   | A business rule stays in the context that owns its data. `libs/infra` holds adapters. An app wires modules and starts work on a schedule.              | Hexagonal Architecture                                                                                                                        | Rule 3 stops the writes. Review for the other rules               |
| 8   | If an invariant must hold at commit for rows of two owners, the database keeps it with a constraint or a trigger. Application code does not repeat it. | Decision of this project                                                                                                                      | Integration specs and review                                      |

### Each file has a declared kind

`tools/generators/src/eslint-rules/file-kinds.map.mjs` lists each kind of file, its path and the imports that it can use. ESLint refuses all other files and imports. Thus the rule also covers a feature that does not exist yet: a new package, folder or app is refused until a person declares it.

| Lint refuses                                                        | Do this                                                                                                                                      |
| ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| A file (`architecture/known-file`)                                  | Move the code to a kind that exists. If the project needs a new folder, declare it in `project.map.mjs`                                      |
| An npm package (`boundaries/dependencies`)                          | Write a port and an adapter in `infrastructure/`. Then declare the package for that context in `contextVendors`                              |
| An import of the `contract/` of another context                     | Add the edge to `contractEdges` in `project.map.mjs`. The edges must not form a cycle                                                        |
| An import of another layer, or of a private file of another context | Change the design. No declaration permits it                                                                                                 |
| A runtime global such as `process` or `setInterval` (`no-undef`)    | Read the environment with `stringEnv()`, `positiveIntEnv()` or `boolEnv()`. For a schedule, add a task. For a network call, write an adapter |

A file in `infrastructure/` has the name `<name>.<role>.ts`. The roles are `adapter`, `client`, `dispatcher`, `factory`, `mapper`, `provider`, `query`, `repository`, `schema` and `where`. A file without a role is often a business rule in the wrong layer.

`project.map.mjs` holds the declarations of a project that started from this boilerplate. Read [Start a project from this boilerplate](./forking.md).

### Lock, decide, write

Some rules need rows that stay locked until the write. Keep the decision out of the repository:

1. The handler opens `prisma.transaction()`.
2. A method of the repository port locks the rows and returns them as an entity.
3. The entity decides. It throws `DomainException` if the rule refuses the change.
4. A second method of the port writes the result.

`PrismaService` in a handler or an application service has two uses only: `transaction()`, and a tenant scope with `runInOrganization()`. Lint refuses a query there. For a job that belongs to an organization, the processor puts the `organizationId` in the command, and the handler opens the scope.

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

```typescript
// DO: a composition controller imports context barrels and dispatches through the buses
import { ListMembersQuery } from '@nestjs-fastify-nx/modules/organizations';

// DO: a context imports the contract of another context along a declared edge
import { organizationMemberAddedPayloadSchema } from '@nestjs-fastify-nx/modules/organizations/contract';

// DON'T: a context imports the barrel or a file of another context
// libs/modules/src/users/… → @nestjs-fastify-nx/modules/audit-log
```

If lint rejects an import or a table access, change the design. For the full dependency matrix, read [architecture.md → Module Boundary Rules](./architecture.md#module-boundary-rules).

### What the outbox is for

The outbox has one task: the state change and the record of its event commit together, or neither commits. Without it, a crash between the database commit and the send loses the event, and a rollback after the send reports a change that never happened. No broker removes this gap, because a broker does not take part in the PostgreSQL transaction. Refer to [Transactional outbox](https://microservices.io/patterns/data/transactional-outbox.html).

**The outbox is not a queue.** It is a transfer point. A queue does the work.

```text
state change + event row   →  relay  →  listener  →  a short write in its own context
(one transaction)                                 →  a BullMQ job  →  worker  →  mail, HTTP, storage
```

The outbox protects an event until the listener adds the job. After that, `redis-queue` holds the job, and it writes its log to disk each second (`appendfsync everysec`). A hard stop of Redis can lose the jobs of the last second. If your project cannot accept this loss, set `appendfsync always` in `docker/compose.yml`. Each write then waits for the disk.

One leader drains the table, and it runs 8 listeners at a time (`OUTBOX_DISPATCH_CONCURRENCY`). A listener that waits for mail or HTTP holds one of these slots for up to 30 seconds. Then the events of all other contexts wait, and more scheduler replicas do not help.

| Sign that the outbox is used as a queue                                | Correction                                                          | Check                                  |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------- | -------------------------------------- |
| An event without a state change                                        | Add a job to a queue                                                | `OutboxPublisher` throws               |
| Code other than the relay reads `outbox_events` to find work           | Subscribe a listener to the event                                   | `libs-groups/prisma-table-ownership`   |
| A listener calls HTTP, mail or storage                                 | The listener adds a job. The worker makes the call                  | `boundaries/dependencies`, then review |
| The name of the event is an instruction, such as `emails.send_welcome` | Name the fact: `users.registered`. The consumer selects the action  | Review                                 |
| A need for a delay, a priority, a rate limit or progress               | Use the options of the job                                          | Review                                 |
| A screen or a report reads old events                                  | Read `audit_logs`. The purge deletes a processed event after 7 days | `libs-groups/prisma-table-ownership`   |

### Outbox or queue

| Situation                                                              | Use                                                                                                   |
| ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Another context must know about a committed change                     | The outbox                                                                                            |
| A committed change starts slow work, and the work must not be lost     | The outbox. The listener adds a job with a fixed `jobId`                                              |
| The row itself records the pending work, such as a file in `VERIFYING` | A job after the commit, through a dispatcher. A scheduled command must find and repeat the stuck rows |
| The caller can repeat the request at no cost, such as a password reset | A job, through a dispatcher. If the queue refuses the job, the caller gets the error                  |
| Work runs on a schedule                                                | A command of the owner, which the scheduler dispatches                                                |

BullMQ ignores `queue.add()` when a job with the same `jobId` exists, also when that job has failed. If a dispatcher must run the work again, call `enqueueUnlessPending()` from `@nestjs-fastify-nx/infra/redis`. It keeps a pending job, and it runs a finished job again if `rerunAfter` contains its state. Do not write this logic again in a context.

### BullMQ, RabbitMQ or Kafka

These products replace what comes **after** the relay. They never replace the outbox. All three can deliver a message two times, so each consumer stays idempotent.

|                       | BullMQ                                                     | RabbitMQ                                                                       | Kafka                                                                                   |
| --------------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------- |
| What it is            | A job queue                                                | A message broker                                                               | A partitioned log                                                                       |
| Select it for         | Background work: retry, delay, priority, rate limit, flows | Messages between services, with routing by exchange and a dead-letter exchange | Many independent consumers of one event history, replay, change data capture, analytics |
| After the consumer    | The job ends. The retention options delete it              | A queue deletes the message. A stream keeps it                                 | The record stays until the retention of the topic ends                                  |
| Conditions            | Redis with append-only persistence and `noeviction`        | Manual acknowledgements and publisher confirms                                 | A partition key for order, and rules for schema changes                                 |
| Cost for this project | None. The stack contains it                                | One more cluster to operate                                                    | One more cluster to operate. The highest cost of the three                              |

**This project uses BullMQ.** The contexts share one database and one deploy, so a broker adds cost and no benefit. Do not add one "for scale". First measure `outbox_lag_seconds`, and make the listeners short.

Change the decision only for one of these reasons:

- **RabbitMQ:** a context is a separate service, and several services need the same messages with different routes. Another language is not a reason, because BullMQ has clients for Python, Go, .NET, Elixir and Rust.
- **Kafka:** several consumers must read the event history again from the start, or a data platform needs the stream. Kafka 4.2 also has queues (share groups), but queues alone do not justify the cost.
- **In both cases, keep the outbox.** Only the relay changes: it publishes to the broker, or [Debezium](https://debezium.io/documentation/reference/stable/transformations/outbox-event-router.html) reads `outbox_events` from the write-ahead log. Refer to [scaling-to-services.md](./scaling-to-services.md#stage-2--separate-data-for-an-edge-context).

BullMQ 6 also has a PostgreSQL backend. It removes Redis from the queue, but its documentation does not describe a job that joins the transaction of the application. Thus it does not replace the outbox.

Sources: [BullMQ](https://docs.bullmq.io/), [BullMQ in production](https://docs.bullmq.io/guide/going-to-production), [RabbitMQ reliability](https://www.rabbitmq.com/docs/reliability), [RabbitMQ streams](https://www.rabbitmq.com/docs/streams), [Kafka design](https://kafka.apache.org/42/design/design/), [Kafka 4.2](https://kafka.apache.org/blog/2026/02/17/apache-kafka-4.2.0-release-announcement/).

### When to declare a read

Declare a read in `TABLE_GRANTS` only in these two cases. In all other cases, use a port or an event.

- **A guard resolves the caller.** `BetterAuthGuard` and `PostgresPbacAdapter` run on each request, before a context has control. They read the membership and the role. They hold no business rule.
- **One SQL statement must join, filter or sort across two tables.** A port cannot give one page from two sources. Examples are the member list, which searches by name or email, and the orphan sweep, which finds files without a user.

### What lint cannot see

- **Triggers.** When the last member leaves, `members_owner_retained` cancels the pending invitations and revokes the API keys in the same transaction. This is rule 8: with an event, a key stays valid until the relay delivers the event.
- **The issuer of an API key.** `api_keys_issuer_is_member` reads `members` when a key is inserted, and locks the row until the commit. This is also rule 8: a check in the application cannot stop a member who leaves at the same time.
- **Better Auth.** It writes `users`, `sessions`, `accounts`, `verifications` and the organization tables through its own Prisma adapter. The contexts give it their decisions through `AuthPolicies`. Do not write these tables from `infra/auth` with our own code.

## Forbidden

### Layers and contexts

| Do not                                                                                                                          | Because                                                                                | Do this                                                                                                                                   | Check                                             |
| ------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| Import the barrel or a file of another context                                                                                  | It couples two contexts without a declaration                                          | Import its `contract/` along a declared edge                                                                                              | `libs-groups/no-cross-context-imports`            |
| Add code to the root of a group, such as `libs/modules/src/index.ts`, or import that root by a relative path                    | No context owns the file, so no rule can check its imports or its tables               | Put the code in a folder                                                                                                                  | `libs-groups/no-cross-context-imports`            |
| Write a table of another owner                                                                                                  | The rules of the owner do not run                                                      | Send a command, or publish an event that the owner handles                                                                                | `libs-groups/prisma-table-ownership`              |
| Pass a query argument that lint cannot read, such as a parameter of type `Prisma.UserWhereInput`                                | The value can hold a relation into a table of another owner                            | Write the object in the query, in a constant or in a function that returns it. For a parameter, use a type that holds only its own fields | `libs-groups/prisma-table-ownership`              |
| Import NestJS, Prisma or an outer layer in `domain/`                                                                            | The domain must run without a framework                                                | Define a port in the domain                                                                                                               | `boundaries/dependencies`                         |
| Import `infrastructure/`, `presentation/` or a `prisma-*` file in an operation                                                  | An operation depends on ports                                                          | Inject the port                                                                                                                           | `boundaries/dependencies`                         |
| Call an external service outside `infrastructure/`                                                                              | A listener or a transaction can then wait for it                                       | Write an adapter behind a port                                                                                                            | `boundaries/dependencies`, `no-restricted-syntax` |
| Import `pg` or `@prisma/*` in a context or a composition lib, or `ioredis` outside an adapter                                   | A separate connection bypasses the table owner, row-level security and the transaction | Use `PrismaService` in a repository. For Redis, write an adapter behind a port                                                            | `boundaries/dependencies`                         |
| Use a dynamic `import()` outside `apps/api`                                                                                     | The import rules do not read it                                                        | Use a static import                                                                                                                       | `no-restricted-syntax`                            |
| Inject a handler                                                                                                                | It bypasses the bus, its trace and its metrics                                         | Dispatch through `CommandBus` or `QueryBus`                                                                                               | `no-restricted-syntax`                            |
| Export a handler, a repository or a repository token                                                                            | Another context can then bypass the public API                                         | Export the command, the query and the result type                                                                                         | `no-restricted-syntax`                            |
| Use `export *` in a barrel, or a variable for the `exports` of a module                                                         | A private file becomes public, and lint cannot see it                                  | Name each export                                                                                                                          | `no-restricted-syntax`                            |
| Add `domain/` or `application/` to a composition lib, or use the database, a queue, the `EventBus` or an external service there | A composition lib only wires and dispatches                                            | Move the logic to the owner                                                                                                               | `no-restricted-syntax`, `boundaries/dependencies` |
| Use `@nestjs/swagger` or `class-validator` outside the presentation layer                                                       | A handler must run without HTTP                                                        | Use pure TypeScript types                                                                                                                 | `boundaries/dependencies`                         |
| Put a port with a business noun in `libs/core`                                                                                  | `libs/core` holds technical capabilities only                                          | Put it in the `contract/` of the owner                                                                                                    | Review                                            |
| Put a rule or a constant of one context in `libs/shared`                                                                        | Another context can then depend on it without a declared edge                          | Put it in the context. Export it from the barrel if an app needs it                                                                       | `pnpm check:workspace`                            |
| Use a queue or the storage in `apps/scheduler`, or a data client in a scheduled task                                            | The task then holds the rule of a context                                              | Dispatch a command of the owner                                                                                                           | `boundaries/dependencies`                         |
| Put `@Cron()` outside `apps/scheduler/src/app/tasks/<name>.task.ts`                                                             | Each replica then runs the job                                                         | Add a task file. It runs through `LeaderJobRunner`                                                                                        | `no-restricted-syntax`, `cron-jobs.spec.ts`       |
| Put a business rule in a controller, a guard, a cron task or a module file                                                      | The rule does not run for the other entry points                                       | Put it in the entity or in the operation                                                                                                  | Review                                            |

### Data and events

| Do not                                                                                     | Because                                                                               | Do this                                                                                                                                                   | Check                                                        |
| ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| Call `queue.add()`, `eventEmitter.emit()` or `EventBus` in an operation                    | The message is lost on rollback, or it is sent for a change that failed               | Publish through `EVENT_PUBLISHER_PORT`, or inject a dispatcher                                                                                            | `boundaries/dependencies`                                    |
| Publish an event outside the callback of `prisma.transaction()`                            | The change commits, then the publisher throws, and the event is lost                  | Publish inside the callback                                                                                                                               | `libs-groups/outbox-publish-in-transaction`                  |
| Query through `prisma.db` or `prisma.dbRead`                                               | The query ignores the active transaction                                              | Use `writeTarget()`, `readTarget()` or `runTenantScoped()`                                                                                                | `libs-groups/prisma-client-access`                           |
| Query a table with row-level security outside `runTenantScoped()`, also through a relation | The query returns no row and no error                                                 | Use the client that `runTenantScoped()` passes to its callback                                                                                            | `libs-groups/prisma-client-access`                           |
| Add a table with an `organizationId` column without row-level security                     | One query without a tenant filter shows the rows of every organization                | Enable row-level security with a policy in the migration. If a guard reads the table before the tenant is known, state the reason in `TABLES_WITHOUT_RLS` | `libs-groups/prisma-client-access`                           |
| Use `$queryRawUnsafe` or `$executeRawUnsafe`                                               | SQL from a string permits injection, and lint cannot read its table names             | Use the tagged template `$queryRaw` or `$executeRaw`                                                                                                      | `no-restricted-syntax`                                       |
| Build SQL with `Prisma.sql`, `raw`, `join` or `empty`                                      | Lint reads the tables of one full template, not of its parts                          | Write the full statement in one template. For a list, use `= ANY(${ids})`                                                                                 | `no-restricted-syntax`, `libs-groups/prisma-table-ownership` |
| Take `$queryRaw` or `$executeRaw` off the client, by destructuring or in a variable        | Lint cannot connect the statement to the client                                       | Use it as a template tag on the client                                                                                                                    | `libs-groups/prisma-table-ownership`                         |
| Call HTTP, storage, mail or a queue inside a database transaction                          | The transaction holds a connection and row locks while it waits                       | Call before or after the transaction. Use the outbox                                                                                                      | Review                                                       |
| Read a row, then write it without a check                                                  | Two requests overwrite each other                                                     | Use a `version` column, a conditional `UPDATE` or a lock                                                                                                  | Review                                                       |
| Use the outbox as a queue                                                                  | It has one relay with 8 slots for all contexts                                        | Read [What the outbox is for](#what-the-outbox-is-for)                                                                                                    | `OutboxPublisher`, `boundaries/dependencies`                 |
| Write a listener that fails or repeats its effect on a second delivery                     | The outbox delivers at least once                                                     | Use a unique key, an upsert or a fixed `jobId`                                                                                                            | Integration spec                                             |
| Add a second migration folder                                                              | The boilerplate has no database with data to keep, and one file shows the full schema | Fold the SQL into `20260501000000_init`. Read [Database Migrations](deployment.md#database-migrations)                                                    | `pnpm check:workspace`                                       |

### HTTP

| Do not                                                         | Because                                                                  | Do this                                                                   | Check                                                 |
| -------------------------------------------------------------- | ------------------------------------------------------------------------ | ------------------------------------------------------------------------- | ----------------------------------------------------- |
| Throw an `HttpException` outside the presentation layer        | The same operation runs under GraphQL and the scheduler                  | Throw `DomainException` with a `kind`                                     | `boundaries/dependencies`                             |
| Build an error body or a `{ data, meta }` envelope             | The global filter owns the shape                                         | Throw, or return the resource                                             | Review                                                |
| Use `ParseUUIDPipe` without a version, or an id without a pipe | It accepts an id that this system never creates                          | `new ParseUUIDPipe({ version: '7' })`                                     | `no-restricted-syntax`                                |
| Read the user from `@Req()`                                    | The type is not checked                                                  | `@CurrentUser() user: AuthenticatedSession`                               | `libs-groups/no-request-user`, `no-restricted-syntax` |
| Hide a field with `@Exclude` or `ClassSerializerInterceptor`   | A new sensitive field is public until a person excludes it               | Map to a DTO that does not declare the field                              | `no-restricted-syntax`                                |
| Add a route without a declaration of its callers               | A reviewer cannot see if the open route is deliberate                    | `@RequirePermission()`, `@Roles()`, `@Public()` or `@AnySignedInCaller()` | `no-restricted-syntax`                                |
| Put `@Roles()` on a tenant endpoint                            | It refuses the owner and admits the staff of the provider                | `@RequirePermission()`                                                    | Review                                                |
| Write your own condition for the next page                     | Without an upper bound, PostgreSQL reads all the pages before the cursor | `keysetAfter(cursor)`                                                     | Review                                                |
| Use a bare id as a cursor                                      | Rows with an equal timestamp repeat or disappear                         | `encodeCursor(sortField, id)`                                             | Review                                                |
| Return `totalCount: -1`                                        | A client reads it as a number                                            | Omit the field                                                            | `no-restricted-syntax`                                |

### Runtime and names

| Do not                                                                                 | Because                                                                    | Do this                                                                | Check                  |
| -------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- | ---------------------------------------------------------------------- | ---------------------- |
| Throw `Error`, `TypeError` or `RangeError` in a context, outside an adapter            | The client receives a generic 500                                          | Throw `DomainException` with a `kind`                                  | `no-restricted-syntax` |
| Query the database in a handler, a listener or an application service                  | The rule and the query then change together                                | Call a repository port. Read [Lock, decide, write](#lock-decide-write) | `no-restricted-syntax` |
| Use `process`, `setInterval`, `fetch` or `globalThis` in a context, outside an adapter | The code then depends on the process and not on a port                     | Use an env reader, a scheduled task or an adapter                      | `no-undef`             |
| Write the name of a queue or an event as a string                                      | A wrong name fails without an error: no worker and no listener receives it | Use `QUEUE_NAMES` and `DOMAIN_EVENTS`                                  | `no-restricted-syntax` |
| Add a module, a listener or a queue that no app runs                                   | The code passes each test and never runs                                   | Import the module in the app. Add a processor for the queue            | `pnpm check:workspace` |

### Functions and types

| Do not                                                                                                                                      | Do this                                                                                                                                                                   | Check                                                                                |
| ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Write a function longer than 50 lines or deeper than 3 blocks                                                                               | Extract a function with a name. Use guard clauses                                                                                                                         | `max-lines-per-function`, `max-depth`                                                |
| Write a function or a constructor with more than 4 parameters                                                                               | Pass one object, or split the class                                                                                                                                       | `max-params`                                                                         |
| Add a boolean flag parameter                                                                                                                | Write two functions, or name the states                                                                                                                                   | `no-restricted-syntax`                                                               |
| Nest a ternary, or assign to a parameter                                                                                                    | Use guard clauses and a new constant                                                                                                                                      | `no-nested-ternary`, `no-param-reassign`                                             |
| Use `any` or a non-null assertion                                                                                                           | Use `unknown` and narrow it                                                                                                                                               | `@typescript-eslint/no-explicit-any`, `no-non-null-assertion`                        |
| Leave a promise without `await` or a `catch`                                                                                                | Await it. For fire-and-forget, use `void` and a `catch` that logs                                                                                                         | `@typescript-eslint/no-floating-promises`                                            |
| Leave a case out of a `switch`                                                                                                              | Handle each state                                                                                                                                                         | `@typescript-eslint/switch-exhaustiveness-check`                                     |
| Import a type as a value                                                                                                                    | `import type`                                                                                                                                                             | `@typescript-eslint/consistent-type-imports`                                         |
| Use a deprecated API                                                                                                                        | Use its replacement                                                                                                                                                       | `@typescript-eslint/no-deprecated`                                                   |
| Write a regular expression for a format that a library validates, such as a UUID, an integer, an ISO date, an email address or a CIDR range | Use the `class-validator` decorator or the Nest pipe in a DTO or a controller. In other code, use `isPostgresUuid()`, `z.regexes.integer`, `z.iso.date()` or `z.cidrv4()` | `no-restricted-syntax` for a UUID, an integer and an ISO date. Review for the others |
| Suppress a rule or a type error, or add a `TODO`                                                                                            | Correct the code                                                                                                                                                          | `noInlineConfig`, `@typescript-eslint/ban-ts-comment`, `no-warning-comments`         |

### Logs and tests

| Do not                                                   | Because                                                        | Do this                                                                                                              | Check                                                                                            |
| -------------------------------------------------------- | -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Call `console`                                           | The line has no request id and no redaction                    | Use the Nest `Logger`. The migration CLI has no Nest application: it writes to `process.stdout` and `process.stderr` | `no-console`                                                                                     |
| Log the message before the fields                        | Pino drops each argument after the message                     | `logger.error({ err }, 'Purge failed')`                                                                              | `no-restricted-syntax`                                                                           |
| Put the text of an error in a log message                | The redaction reads fields, not the message                    | Log `{ err }`, or use `safeErrorSummary(err)`                                                                        | `no-restricted-syntax`                                                                           |
| Log a token, a key, a password or personal data          | Logs have more readers than the database                       | Log the id                                                                                                           | Review                                                                                           |
| Wrap an error only to add context                        | In production, the logger keeps the `type` and the `code` only | Log the context as fields, then throw the original error                                                             | `no-restricted-syntax`                                                                           |
| Mock Prisma or a repository in a spec of a context       | A mock accepts SQL that PostgreSQL refuses                     | Use `createModuleHarness()`                                                                                          | `no-restricted-syntax`                                                                           |
| Test that a class forwards to another class              | The types already prove it                                     | Test the behaviour. Read [Testing](#testing)                                                                         | Review                                                                                           |
| Write a test for each change                             | A test that finds no real fault still costs time in each run   | Test only the rules in [When to write a test](#when-to-write-a-test)                                                 | Review                                                                                           |
| Read an environment variable that no env schema declares | A wrong value silently becomes the default                     | Declare it in `env.validation.ts` of each app that reads it, or in `env-schema.ts`                                   | `pnpm check:workspace`. Read [What the environment check sees](#what-the-environment-check-sees) |
| Let a spec read a value from the local `.env`            | The result changes from one machine to the next                | Set the value with `vi.stubEnv()`                                                                                    | Review                                                                                           |

### What the environment check sees

`pnpm check:workspace` reads each literal name in `process.env`, in `config.get()` and `config.getOrThrow()`, and in `intEnv()`, `positiveIntEnv()`, `boolEnv()` and `stringEnv()`.

- **A file of an app** can read the names in the `env.validation.ts` of that app, in `env-schema.ts` and in each `<name>-env-schema.ts` of `libs/shared`.
- **A file of a lib** can read the names in any schema. The check does not know which apps run the lib, so the reviewer makes sure that each of those apps declares the name.
- **Code that runs without an env schema** can read `process.env` directly: the migration CLI, `prisma/seed.mjs`, the tools, a configuration file outside `src/` of a lib, `libs/testing` and `libs/api-client`. No server app runs this code after the validation at boot.
- **A name that the code builds at run time** is not visible to the check. Write the full name.

## Common pitfalls

| Symptom                                                | Cause                                                                                                          | Correction                                                                                                                                   |
| ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Webpack warns `export 'X' was not found`               | A type is imported as a value, and swc puts it in `design:paramtypes`                                          | `import type`                                                                                                                                |
| A query on a tenant table returns no rows and no error | Row-level security has no organization in scope                                                                | `runTenantScoped()`. In a job, declare `runInOrganization()` or `runAsSystem()`                                                              |
| A tenant list is slow for one organization only        | It sorts by a column of another table, so PostgreSQL reads that table until it finds enough rows of the tenant | Sort by a column of the table that holds `organizationId`, with an index on `(organizationId, createdAt DESC, id DESC)`                      |
| A row is missing immediately after its write           | The read went to the replica                                                                                   | `writeTarget()`                                                                                                                              |
| A cron job logs `permission denied for table`          | `scheduler_user` has privileges only on the tables of its jobs                                                 | Add the `GRANT` in `docker/postgres/provision-runtime-roles.sh`. Seed a row for the job in `app.module.integration.spec.ts` of the scheduler |
| A cron job runs two times at the same time             | `@nestjs/schedule` does not serialize runs                                                                     | Run the job through `LeaderJobRunner`                                                                                                        |
| `CommandHandlerNotFoundException` in one app only      | The module with the handler is not in the `AppModule` of that app                                              | Import the module of the context, or its maintenance module                                                                                  |
| An outbox row stops after one attempt                  | `DomainException` is permanent by default                                                                      | Set `permanent: false` only if a later attempt can succeed                                                                                   |
| An environment variable keeps its default              | A module-level constant reads it before `ConfigModule` loads `.env`                                            | Read it in a constructor or in a function                                                                                                    |
| A second email does not arrive                         | Its `jobId` is equal to the `jobId` of an email from the last 30 days                                          | Read [Email Job Idempotency](#email-job-idempotency)                                                                                         |

For failures in dependencies, bootstrap, metrics and rate limits, read [contributor-gotchas.md](./contributor-gotchas.md).

## What only a review can find

Lint reads paths, imports and syntax. It does not read the meaning of the code. In each review, look for these errors:

| Question                                                       | Correct answer                                                                                                                                      |
| -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Does an amount of money use a floating-point number?           | No. Use an integer in the smallest unit, or `Decimal`                                                                                               |
| Does the code read a row, decide, and then write it?           | It locks the row, or the write has a condition on the version                                                                                       |
| Does a call to an external service run inside a transaction?   | No. Call it before or after the transaction                                                                                                         |
| Can a retry send the same message or payment two times?        | No. Save the attempt before the call. If the call times out, save the result as unknown, and do not repeat it until a second query shows the result |
| Does a list have an upper limit?                               | Yes, in the port and in the query                                                                                                                   |
| Does the process keep a state in memory between two requests?  | No. Each replica has its own memory. Use Redis or the database                                                                                      |
| Does a public webhook check its signature before it does work? | Yes, on the raw body                                                                                                                                |
| Can a fake adapter run in production?                          | No. The module refuses to start                                                                                                                     |
| Does a rule sit in an adapter, a guard, a processor or an app? | No. It is in the entity or in the operation                                                                                                         |

## Logging

Create a `Logger` from `@nestjs/common` with the name of the class. The apps replace its output with [nestjs-pino](https://github.com/iamolegga/nestjs-pino). Put the fields first and the message second. Pino drops an object that comes after the message.

```typescript
// DO
private readonly logger = new Logger(PurgeDeletedUploadsHandler.name);
this.logger.error({ err, fileId: id }, 'Stored-file retention purge failed');

// DON'T
this.logger.error('Stored-file retention purge failed', { err, fileId: id });
console.error(err);
```

Pino logs are structured JSON, correlated with `X-Request-Id`, and automatically included in Sentry events and OpenTelemetry traces.

## Error Handling

Read [error-handling.md](./error-handling.md) for the full rules: which `kind` to throw, which
status the client gets, the `ERROR_CODES` catalog, and the masking of every `5xx`.

The short version:

- Throw `DomainException` from `@nestjs-fastify-nx/core` and pick a `kind`, never a status.
- Do not hand-roll a validation error: `ProblemDetailsValidationPipe` owns `422` for DTO failures.
- Translate expected database conditions (for example Prisma `P2002`) at the repository or
  application boundary. The global exception filter is only the last line of defence.
- Never make a client response more verbose to help debugging. Use structured logs and Sentry
  with the `requestId`.

### Input Validation

Use `class-validator` decorators on DTOs. The global `ProblemDetailsValidationPipe` automatically
converts validation failures to RFC 9457 Problem Details with a flat `errors[]` array. It never
echoes the rejected value; `path`, `rule`, and safe constraint metadata are sufficient for clients.

```typescript
export class CreateUserDto {
  @IsEmail()
  email: string;

  @MinLength(8)
  password: string;
}
```

**Never** hand-roll error responses — the global filter owns the shape.

## DTOs

**Application and presentation DTOs are separate, deliberately.** An application DTO is the transport
type a handler returns; a presentation DTO is the HTTP shape. Reusing one for both is what makes the
application layer import `@nestjs/swagger`, and the layering is gone the moment it does — a handler
must stay callable from REST, GraphQL, or a queue consumer without dragging HTTP along.

```typescript
// libs/modules/src/organizations/application/dto/member-list-item.dto.ts
// Pure TS. No @nestjs/swagger, no class-validator — nothing framework-shaped.
export interface MemberListItemDto {
  id: string;
  email: string;
  role: string;
}

// libs/modules/src/organizations/presentation/dto/members.dto.ts
// Swagger decorators live under presentation/ — this DTO and the controller.
export class UserListItemResponseDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  email!: string;

  @ApiProperty()
  role!: string;
}
```

The duplication is the point: it buys the boundary. **Placement rule:**
`class-validator` belongs only in DTO files; `@nestjs/swagger` only in
presentation DTOs and controllers (`<ctx>.dto.ts` / `<ctx>.controller.ts` in a
leaf, `presentation/**` in an engine). Operation files and ports stay
framework-agnostic. Sensitive columns are kept out of responses by
projecting into a purpose-built DTO that simply never declares them — not by `@Exclude`.

**Re-export from module barrel only what is public.** Keep domain entities and repositories private. Command/query **handlers stay private** — they are registered with the global `CommandBus`/`QueryBus` by `CqrsModule.forRoot()`'s explorer and are never injected directly. Export the **command/query classes + their result types** so composition libs and cross-cutting resolvers can dispatch `commandBus.execute(new SomeCommand(...))` / `queryBus.execute(new SomeQuery(...))`. Queries/commands extend `Query<TResult>`/`Command<TResult>` so `execute()` infers the return type.

```typescript
// libs/modules/src/users/index.ts
export { UsersModule } from './users.module';
export { UserProfileResponseDto } from './presentation/dto/auth-response.dto';
// Query class + result type — consumers dispatch via QueryBus, no handler injection.
export {
  GetUserProfileQuery,
  type UserProfileResult,
} from './application/queries/get-user-profile';

// Don't export: User (entity), UserRepository, GetUserProfileHandler (handlers are
// found by the CqrsModule explorer, so they never need to leave the module).
```

## Testing

### When to write a test

Do not write a test for each change. First, name the fault in production that the test can find. If you cannot name one, do not write the test. If a type, a lint rule or an existing test already finds the fault, do not write the test.

Write a test for these changes:

- **Money or access**: a rule that moves money or credit, or that grants or revokes access.
- **A business rule with branches**: an invariant, a change of status, a calculation, a limit or a parser.
- **Concurrency**: a lock, a version check, a retry, or an effect that must occur only one time.
- **SQL that has logic**: a trigger, a constraint, raw SQL, or a query with a cursor or a join.
- **A bug in behaviour**: one test that fails without the correction.
- **A read of a table of another owner**: `TABLE_GRANTS` refuses an entry without a spec.

Do not write a test for these changes:

- A create, read, update or delete that has no rule of its own.
- A module, a provider, a controller or a resolver that only forwards.
- A DTO with standard decorators only, or a mapper that only copies fields.
- A configuration value, a constant, a log line or a text.
- A refactor that keeps the behaviour. The existing tests must pass.
- The behaviour of a library or of the framework.

No project has a coverage threshold, because a percentage makes people write tests that find nothing. Do not add a threshold, and do not write a test only to increase the percentage.

These rules apply to new tests. Do not delete an existing test as a side effect of a different change.

### How to write a test

Test a behaviour at the lowest level that can show its failure. One behaviour has one test. The approach comes from [Software Engineering at Google](https://abseil.io/resources/swe-book/html/ch12.html): test through the public API, and test the result, not the calls.

| Level       | Use it for                                                              | Where                                                     |
| ----------- | ----------------------------------------------------------------------- | --------------------------------------------------------- |
| **Unit**    | Pure rules: entities, value objects, policies, parsers                  | `*.spec.ts` next to the source, without a test double     |
| **Context** | Commands, queries and jobs of one context, with real SQL and real rules | `<ctx>.integration.spec.ts`, with `createModuleHarness()` |
| **E2E**     | The main flows across contexts, through HTTP                            | `apps/api/e2e/`, with `createTestApp()`                   |

Two suites check a rule for all contexts. Do not repeat these tests in a context:

- `libs/infra/src/database/lib/tenant-policies.integration.spec.ts` reads the catalog of PostgreSQL. It checks the policy of each table that has row-level security. A table has the tenant policy, or it [accepts only inserts](forking.md#protect-a-table-that-accepts-only-inserts).
- `apps/api/e2e/security/route-contract.e2e-spec.ts` reads the OpenAPI document. It checks that each protected route refuses a request without a session, and that each id parameter refuses a malformed id.

**A context has one behaviour suite.** The suite starts the module of the context with a migrated database. It connects as the role that the application uses. It sends commands and queries through the bus, and reads the result through a query or from the table. Thus you can change a handler, a repository or a port, and the suite does not change. The generator writes the first tests of the suite. Add a test only for a change that [When to write a test](#when-to-write-a-test) names.

```typescript
describe('teams', () => {
  let harness: ModuleHarness<PrismaService>;

  beforeAll(async () => {
    harness = await createModuleHarness({
      imports: [AuthorizationModule, UsersModule, OrganizationsModule],
      prisma: PrismaService,
    });
  });

  afterAll(() => harness?.close());

  beforeEach(() => harness.reset());

  it('refuses a name that the organization uses', async () => {
    await seedTeam('Platform');

    await expect(harness.execute(new CreateTeamCommand(ORG, 'Platform'))).rejects.toMatchObject({
      kind: 'conflict',
      code: 'team_name_taken',
    });
  });
});
```

- **Do not replace the database.** Lint refuses a mock of a project file, a fake repository and a cast to a repository port in `libs/modules`. A fake accepts a query that PostgreSQL refuses.
- **Replace only what is outside the process.** Give a fake of the storage, the mail server or a queue in `overrides`.
- **Test a race with `loseRaceTo()`.** It holds the row lock until the operation waits for it. Do not use a delay.
- **Run one suite while you write it.** Use `pnpm nx test modules -- <suite>.integration`, for example `roles.integration`. To run all the specs of a context, use `VITEST_LANE=all pnpm nx test modules -- src/<ctx>/`. Docker is necessary.
- **Split a large suite by feature.** For example, `organizations` has `roles.integration.spec.ts` and `teams.integration.spec.ts`.
- **Prove that a test can fail.** For a rule about money or access, write one test for each row of its decision matrix. Then break the rule and make sure that the test fails. `MUTATION_CONTEXT=<ctx> pnpm exec stryker run` in `libs/modules` does this for all the code of a context. Do not change `libs/modules` while it runs, because it writes in the source files.

The pipeline runs these tests in two places:

- **A pull request** runs the unit specs of the affected projects, and only the integration specs that import a changed file. A change to `prisma/`, `docker/` or `libs/testing/` runs all of them.
- **The nightly check** (`full-check.yml`) runs all the specs. Its `mutation-tests` job breaks the code of each context in its list, and fails if the tests find less than 75% of the faults. If a context moves money or grants access, add it to that list.

Read the API of the harness in [`libs/testing/README.md`](../libs/testing/README.md#createmoduleharness). If your project has old specs with fake repositories, read [Replace the fake repositories of your contexts](forking.md#replace-the-fake-repositories-of-your-contexts).

## Conventions

| Convention     | Style       | Example                           |
| -------------- | ----------- | --------------------------------- |
| File names     | kebab-case  | `create-user.ts`                  |
| Class names    | PascalCase  | `CreateUserHandler`               |
| Function names | camelCase   | `publishUserRegistered()`         |
| JSON keys      | camelCase   | `{ userId: '...', email: '...' }` |
| Error `code`   | snake_case  | `duplicate_email`, `not_found`    |
| HTTP headers   | kebab-case  | `X-Request-Id`, `Content-Type`    |
| Env vars       | UPPER_SNAKE | `AUTH_RATE_LIMIT_MAX`             |

## Comments

**Zero comments in new code.** Not "few" — zero, including JSDoc and `TODO`. Meaning is carried by naming, small functions, explicit types, and tests. A decision that cannot be expressed that way goes in the relevant guide under `docs/`. Pre-existing comments stay; never run a comment-stripping sweep as a side effect.

## Email Job Idempotency

`EmailNotificationProcessor` records successful sends in Redis by `job.id` for 30 days and reuses a deterministic SMTP `Message-ID`. Normal BullMQ redelivery after a completed attempt is therefore suppressed. Raw SMTP is still an at-least-once boundary: a worker crash after the SMTP server accepts a message but before Redis records success can redeliver it. The stable `Message-ID` lets providers and mail clients deduplicate that rare case.

**Consequence for jobId design:** every email job whose `jobId` is reused within 30 days will be silently deduplicated. This is correct for stalled-recovery (same logical send), but wrong if the intent is a genuine re-send triggered by the user.

Rules for producers that call `queue.add('email-notification', payload, { jobId: '...' })`:

- **Single-fire flows** (welcome email): use `${purpose}__${event.eventId}` — the outbox eventId is unique per event, so no dedup window applies across separate sends.
- **Auth emails** (password reset, verification, invitation): `createAuthMailDispatcher()` builds `auth-email__${templateId}__${fingerprint}` from the content. A new token gives a new body, so each new request sends. A retried callback with the same body does not.
- **Other resendable flows** (ops retrigger): include a timestamp or nonce in the jobId, so each resend is a distinct job.
- **Anti-pattern** (will silently drop resends within 30 days): `${userId}__${type}` with no timestamp. If a user requests two verification emails within that window only the first will be delivered.

## HTTP Idempotency & Request Timeout

Two cross-cutting resilience layers wrap every HTTP request.

**Idempotency-Key (Stripe pattern)** — `register-idempotency.ts` returns a global Nest
interceptor for authenticated mutating `/api/v1/*` requests. Acquisition and replay run
after authentication and authorization guards on every request, including retries.
A Fastify `onSend` hook, registered before `@fastify/compress`, captures the final status
and uncompressed serialized body for exact replay.

- First request wins an atomic `SET NX` lock (Redis cache DB 5), runs, and its 2xx
  response is stored and replayed byte-for-byte on retries (`Idempotent-Replayed: true`).
- Concurrent duplicate → `409 idempotency_key_conflict`; key reused with a different
  body (fingerprint = `method + url + body`) → `422 idempotency_key_mismatch`; malformed
  key → `400 idempotency_key_invalid`.
- The route declares a different replay policy with `@IdempotentReplay()` from
  `@nestjs-fastify-nx/contracts`:
  - `IDEMPOTENT_REPLAY.WITHHELD`: the response holds a one-time secret, and the API does not store
    it. A retry after a success gets `409 idempotency_key_consumed` until the record expires.
    `POST /api/v1/api-keys` uses it.
  - `IDEMPOTENT_REPLAY.DISABLED`: the route ignores the key. `POST /api/v1/upload/presign` and
    `POST /api/v1/upload/confirm` use it, because their responses hold a URL that expires before the
    record does. A repeated `confirm` finds the same file through the unique `sourceKey`.
- Scope: the store key hashes verified session ID + user ID + active organization, or
  verified API-key ID + organization, together with the client key. Raw credentials and
  IP addresses never select the cache scope. Anonymous writes bypass idempotency.
- **Fail-open** on a Redis error (mirrors the throttler). A **4xx** releases the lock so the
  client may retry — it was rejected before the handler could commit anything. A **5xx keeps
  the record pending until its TTL**, so a retry gets `409` instead: a 500 says nothing about
  whether the mutation committed (a post-commit step, an in-process listener, or the response
  mapping can throw after the write landed), and releasing the lock would invite the retry that
  duplicates it. An upload holds a longer lock while it runs; its 5xx shortens the lock to
  `IDEMPOTENCY_LOCK_TTL_SECONDS`. A `504` is the most visible case of the same uncertainty, not a special one.
- **Invariant:** `IDEMPOTENCY_LOCK_TTL_SECONDS * 1000 > HTTP_REQUEST_TIMEOUT_MS` (validated
  on boot) so a finishing request always still owns its lock — preventing a lock-steal.
- Switching active organizations selects a separate verified cache scope; responses from
  the previous organization are never replayed into the new one.

> **Do not use `Idempotency-Key` to deduplicate payments or webhooks.** The keys are in
> `redis-cache`, which has no persistent volume, and the layer fails open. A Redis restart or
> outage lets the same request run twice. An anonymous webhook bypasses the layer fully.
> Store the event id of the provider in a PostgreSQL column with a `UNIQUE` constraint. Insert
> that row in the same transaction as the business write.

**Request timeout** — a global `TimeoutInterceptor` (`HTTP_REQUEST_TIMEOUT_MS`, default
30s) aborts a handler that runs too long with `504 request_timeout`. It does not apply to
WebSocket handlers. Node cannot cancel the orphaned promise, so background work still completes;
the client just stops waiting and the socket is freed. Auth routes (`reply.hijack()`)
bypass the Nest pipeline and are unaffected.

## Read Replica Routing

Repositories resolve their client through the transaction-aware accessors on
`PrismaService`: `writeTarget()` (primary, or the ambient transaction when one is
open) and `readTarget()` (replica when configured, otherwise the primary). Lint
refuses `prisma.db` / `prisma.dbRead` outside `libs/infra/src/database`:
a direct client bypasses the AsyncLocalStorage transaction and silently loses outbox
atomicity. Only `createBetterAuth()` receives `prisma.db`, because Better Auth opens its own
transactions.

**Rules:**

- List/aggregate reads **SHOULD** use `readTarget()`; they tolerate the typical
  10–50 ms replication lag.
- A list or a count that a caller reads to check a revocation, a cancellation or a read mark
  **MUST** use `writeTarget()` — replica lag would show the revoked item as live.
- Single-row PK/UK lookups that a request may read immediately after its own
  write **MUST** use `writeTarget()` — replica lag would surface as 404.
- `exists`-style pre-checks before a write may use `readTarget()`: a
  false-negative on lag is safe because the unique constraint enforces
  correctness at write time.
- Better Auth, the outbox relay, and interactive transactions are permanently
  bound to the primary.

## Production Quality

- No half-finished code on main
- No `TODO` comments (new code has zero comments, see [Comments](#comments))
- No temporary solutions or hacks
- A test for each rule that [When to write a test](#when-to-write-a-test) names, and no test for the other code
- All breaking changes documented in `CHANGELOG.md`
