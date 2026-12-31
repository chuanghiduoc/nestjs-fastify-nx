# Domain Module Anatomy

What each file in a context folder is for. For the generator, read
[Creating a module](./creating-a-module.md). For the rules that lint applies, read
[Code standards](./code-standards.md).

## 1. The tier ladder

A context is a folder `libs/modules/src/<context>/`. The `modules` group is one Nx project and one
package, so a context has no project, package or tsconfig of its own. Consumers import
`@nestjs-fastify-nx/modules/<ctx>`, or `<ctx>/contract` for its
[published contract](#contract--the-published-contract-optional).

- **Leaf**: a flat folder, the default. `pnpm gen:module` makes one.
- **Engine**: the same folder with the DDD subfolders that it needs. The current engines are `users`,
  `organizations`, `api-keys`, `feature-flags`, `upload` and `audit-log`.
- **Composition**: an orchestrator project in `libs/composition/`. Read
  [Why `scope:composition`?](./architecture.md#why-scopecomposition).

Start as a leaf. Promote only when invariants or the number of listeners force it. Only relative import
paths change: the barrel and the package stay the same.

| Role           | Leaf file                                           | Engine folder                                               |
| -------------- | --------------------------------------------------- | ----------------------------------------------------------- |
| Domain         | `<ctx>.entity.ts`, `*.vo.ts`                        | `domain/{entities,value-objects,ports}/`                    |
| Application    | `create-<ctx>.ts`, `list-<ctx>.ts`, `*.listener.ts` | `application/{commands,queries,listeners,ports,dto}/`       |
| Infrastructure | `prisma-<ctx>.repository.ts`                        | `infrastructure/{repositories,dispatchers}/`                |
| Presentation   | `<ctx>.controller.ts`, `<ctx>.dto.ts`               | `presentation/{controllers,dto}/`                           |
| Root           | `<ctx>.module.ts`, `index.ts`                       | The same, at the context root, with `*-listeners.module.ts` |

Each engine folder is optional. The repository port of a leaf is the flat file
`<ctx>-repository.port.ts`. The behaviour suites (`*.integration.spec.ts`) stay at the context root, and
unit specs stay next to their source.

## 2. What DDD + Hexagonal + CQRS mean here

- The domain defines **ports** (interfaces). Infrastructure supplies **adapters**.
- A controller dispatches a `Command` or a `Query` through a bus. It never calls a handler.
- Domain files import only `core` and `shared` primitives. Application files import the domain.
  Adapters implement ports. Controllers import the application and map results to HTTP DTOs.

## 3. Request flow

```text
GET /api/v1/users/me
  → UsersController.getProfile()      presentation, dispatches GetUserProfileQuery
  → GetUserProfileHandler             application, injects USER_REPOSITORY_PORT
  → PrismaUserRepository.findById()   infrastructure, implements the port
  → PostgreSQL
```

A command uses `CommandBus` in the same way. Events do not use the in-memory `EventBus` of
`@nestjs/cqrs`: they go through the [outbox](./architecture.md#eventing).

## 4. File types, one by one

### `<ctx>.entity.ts` — aggregate roots

A plain class with the identity and the business rules. Make one only when there is an invariant: a leaf
can start with a record type on its port.

- The constructor is private. `reconstitute()` builds the entity from a stored row, and only the
  repository calls it. `create()` makes a new aggregate and checks its rules, for example
  `Team.create()`. `User` has no `create()`, because Better Auth creates accounts.
- No public setters. A method changes the state, or throws a `DomainException`.
- Never import Prisma, `@nestjs/swagger` or `class-validator`.
- An enum such as `UserStatus` lives next to the entity. The barrel exports it for DTOs and GraphQL.

### `*.vo.ts` — immutable value objects

A wrapper for a primitive with its own rule, such as `Email`. It extends `ValueObject<T>` from
`libs/core`, whose `equals()` compares by value.

- `fromPersistence()` trusts a stored value. If your context writes the value, add a `create()` that
  validates the input and throws a `DomainException`.
- No method changes the value.

### `<ctx>-repository.port.ts` — repository interfaces

An interface and a `Symbol` token, because an interface does not exist at runtime. Make one for each
aggregate that needs persistence.

- The module binds it: `{ provide: USER_REPOSITORY_PORT, useClass: PrismaUserRepository }`.
- A handler injects the token, never the class.
- A capability without a domain meaning, such as a queue, gets its own port:
  `upload-verification.dispatcher.ts` in `upload`.

### `create-<ctx>.ts` / `<verb>-<ctx>.ts` — colocated command + handler

One file for each operation that changes state, with the `Command<TResult>` and its handler. This
short form of `users/application/commands/ban-user.ts` leaves out the permission checks and the session
revocation:

```typescript
@CommandHandler(BanUserCommand)
export class BanUserHandler implements ICommandHandler<BanUserCommand, void> {
  constructor(
    @Inject(TRANSACTION_PORT) private readonly database: TransactionPort,
    @Inject(USER_REPOSITORY_PORT) private readonly users: UserRepositoryPort,
    @Inject(EVENT_PUBLISHER_PORT) private readonly events: EventPublisherPort,
  ) {}

  async execute({ actorId, userId }: BanUserCommand): Promise<void> {
    await this.database.transaction(async () => {
      await this.users.lock([actorId, userId]);
      if (!(await this.users.ban(userId))) return;
      await this.events.publish({
        eventId: generateId(),
        eventType: DOMAIN_EVENTS.USERS_BANNED,
        aggregateId: userId,
        occurredAt: new Date(),
        organizationId: null,
        payload: { actorId },
      });
    });
  }
}
```

- A handler opens a transaction through `TRANSACTION_PORT`, never `PrismaService`. It is necessary when
  the command publishes an event or has more than one write. Read
  [Lock, decide, write](./code-standards.md#lock-decide-write).
- A repository that writes a table with an `organizations.*` trigger opens `PrismaService.transaction()`, also
  for one write. Read [Outbox](./contributor-gotchas.md#outbox).
- List the handler in `providers`. Never export it, and never inject it: `CqrsModule.forRoot()` finds it.
- `Command<TResult>` gives `commandBus.execute()` its return type.

### `list-<ctx>.ts` / `get-<ctx>.ts` — colocated query + handler

The same shape with `Query<TResult>` and `@QueryHandler`, one file for each read.

- A list calls `findAllCursor()` and returns `{ data, hasMore, lastCursor }`, with `lastCursor` from
  `lastCursorOf(items)`. Read [Pagination Strategy](./architecture.md#pagination-strategy).
- An absent resource is a `DomainException` of kind `not_found`, never a `NotFoundException`. Build it in
  an errors file with `fieldProblem(...)`, as `users/application/user-errors.ts` does. That function sets
  the `title` of the `kind`. The default title fits only `validation`.

### Application result types — pure TS (leaf: operation file; engine: `application/dto/`)

An interface without decorators, so the handler also works for GraphQL and jobs. Declare it in the file of
the operation. When several operations of an engine share it, put it in `application/dto/`.

### `<name>.listener.ts` — domain-event subscribers

An `@Injectable()` class with an `@OnEvent()` method that starts the reaction to one event. Example:
`users/application/listeners/user-registered.listener.ts`.

```typescript
@OnEvent(DOMAIN_EVENTS.USERS_REGISTERED, { async: true, promisify: true, suppressErrors: false })
async handle(event: DomainEvent): Promise<void> { /* parse the payload, add the job */ }
```

- Keep these three options. Without them, Nest hides an error and the relay marks the event as delivered.
- Parse `event.payload` with the schema of the contract. The relay rebuilds the event from a row, so the
  type proves nothing.
- Delivery is at least once. Put `event.eventId` in the `jobId`, because BullMQ ignores a second job with
  the same id. A `jobId` must not contain `:`. Use `__`.

### `prisma-<ctx>.repository.ts` — the Prisma adapter

The only kind of file in a context that reads or writes a table. It implements one repository port and
injects `PrismaService`.

- Use `writeTarget()`, `readTarget()` or, for a table with row-level security, `runTenantScoped()`. Read
  the [accessors](../libs/infra/src/database/README.md#repository-accessors). Lint refuses `prisma.db` and
  `prisma.dbRead`, which lose the open transaction.
- Translate database errors here: `isUniqueViolation(error)` becomes a `DomainException` of kind
  `conflict`. Throw each other database error again, and the global filter masks it.
- An adapter has no spec. The behaviour suite runs it with real PostgreSQL.

#### Concurrent writes

Feature flags, organization roles and teams have a `version` column, and their updates are a
compare-and-set. Other aggregates use last-write-wins. Add a `version` column before you rely on this
protection.

- The `where` clause matches the key, the tenant column and the `version` that the entity was read with.
- If only Nest writes the table (`feature_flags`), increment the version in the same statement.
- If Better Auth also writes the table (`organization_roles`, `teams`), do not increment in Nest. A
  `BEFORE UPDATE` trigger does it when a business column changes, but not for `teams.memberCount`.
- If no row matches, the repository reads again with the same tenant predicate and returns `'not_found'`
  or `'stale'`. The handler maps the result with an exhaustive `switch`. `'stale'` becomes `conflict`,
  `ERROR_CODES.CONFLICT` and `permanent: false`, because a retry on fresh data can succeed.
- Never expose `version` in a DTO, a result or an event payload.

### `<ctx>.controller.ts` — HTTP handlers

Routes that map HTTP to a dispatch through `CommandBus` or `QueryBus`:

```typescript
@Get('me')
@AnySignedInCaller()
@ApiOkResponse({ type: UserProfileResponseDto, description: 'The current user profile.' })
@ApiCommonErrors({ validation: false, notFound: true })
getProfile(@CurrentUser() user: AuthenticatedSession): Promise<UserProfileResponseDto> {
  return this.queryBus.execute(new GetUserProfileQuery(user.userId));
}
```

- The guards are global, so do not add `@UseGuards`. Each route declares `@RequirePermission()`,
  `@Roles()`, `@Public()` or `@AnySignedInCaller()`. `@ApiCookieAuth` only documents.
- Read the caller with `@CurrentUser()` from `@nestjs-fastify-nx/infra/auth`. It works for REST and
  GraphQL. Do not copy it or its type `AuthenticatedSession` into a context.
- Return the presentation DTO, and document errors with `@ApiCommonErrors`.
- A route that combines contexts goes in a composition lib, such as `AdminUsersController` in `admin`.

### `<ctx>.dto.ts` — request/response DTOs

Classes with `class-validator` for requests and `@ApiProperty` for responses. A list filter extends
`CursorPaginationDto`, which adds `limit` and `startingAfter`.

| Type                                     | Role         | Decorators                                 |
| ---------------------------------------- | ------------ | ------------------------------------------ |
| `UserProfileResult`, `MemberListItemDto` | Application  | None                                       |
| `UserProfileResponseDto`                 | Presentation | `@ApiProperty`                             |
| `ListMembersFilterDto`                   | Presentation | `class-validator` + `@ApiPropertyOptional` |

- Never use an application type in `@ApiOkResponse`. Make the presentation class.
- For the permitted imports of each file, read [DTOs](./code-standards.md#dtos).

### `<ctx>.module.ts` — the module wiring

Registers the controllers, the handlers and the port bindings.

- Export only the token of a port that `contract/` publishes, and mark that module `@Global()`. Never
  export a handler or a repository token.
- **A context with a listener needs a listeners module**, because only `apps/scheduler` runs the outbox
  relay. It holds the listener and its queues, without the controllers. Import it in
  `apps/scheduler/src/app/app.module.ts`. `pnpm check:workspace` reports a listener that the scheduler
  does not provide.
- If the main module also needs the listener, import the listeners module, as `UsersModule` does. Do not
  declare the listener again.

### `index.ts` — the public barrel

The only entry for other libs, apart from `contract/index.ts`. Export the module, the commands, the
queries, their result types and the enums that a consumer needs. Handlers, entities and adapters stay
private.

### `contract/` — the published contract (optional)

What other contexts can depend on: one zod schema for each event payload with its inferred type, and the
ports that other contexts call. Example: `organizations/contract/organization-events.ts`.

- Add the `./<ctx>/contract` entry to `libs/modules/package.json`. The `./*` entry is not sufficient,
  because `@nx/enforce-module-boundaries` compares only literal entries.
- A contract file imports only `zod`, `@nestjs-fastify-nx/shared` and files of its own `contract/`.
- The owner imports its contract by a relative path. Apps and composition import it freely. Another
  context needs an edge in `CONTRACT_EDGES`
  (`tools/generators/src/eslint-rules/context-edges.map.mjs`) or in `contractEdges` (`project.map.mjs` in
  the same folder). The edges must stay acyclic. Today they are `notifications → organizations`,
  `organizations → users` and `users → sessions`.

**Events**

- The publisher types its payload with the inferred type, so a missing field is a compile error. The schema
  of a trigger event matches the trigger SQL, and an integration spec parses the stored row with it.
- Event names stay in `DOMAIN_EVENTS` in `@nestjs-fastify-nx/shared`.
- `audit-log` records each stream. It keeps its own tolerant schema and needs no edge.

**Ports**

- A port is an interface, its token, and its input and result types, such as `USER_DIRECTORY_PORT` of
  `users`. The types use primitives and `@nestjs-fastify-nx/shared` only, never a value object.
- The owner implements the port. `libs/core` holds only the ports of technical capabilities.
- The app imports the `@Global()` module of the owner one time, and the consumer injects the token.
- A port does not lock a row for its caller. A rule across two contexts that must hold at commit is a
  constraint or a trigger.

### Table ownership

Each Prisma model has one owner in `tools/generators/src/eslint-rules/table-ownership.map.mjs`: a context,
or an infra folder. Only the owner writes the table. `TABLE_GRANTS` declares each read by another accessor,
with a reason and a spec. For the current reads, read
[Scaling to services](./scaling-to-services.md#table-ownership).

`libs-groups/prisma-table-ownership` reports a delegate call, a relation key in a query and a table name in
raw SQL. It uses types, so `session.user` or `dto.team` never match. It follows a constant or a function to
its file, and reports a value that it cannot follow if the value can reach a forbidden table. A model
without an owner fails the map spec.

### `testing/` — row builders and fakes of external services

Code that more than one suite of the context needs:

- **Row builders**, such as `organizations/testing/organization-rows.ts`. A builder returns data, and the
  suite writes it with `harness.owner.db`.
- **Fakes of external services**, such as `upload/testing/in-memory-object-storage.ts`. Pass one to
  `createModuleHarness()` in `overrides`. It must obey the contract of its port.

Do not write a fake repository: lint refuses it, because a fake accepts a query that PostgreSQL refuses.

Two faults that CI or the commit hook finds:

- A method of a fake that is `async` without an `await` fails `@typescript-eslint/require-await`. Return
  `Promise.resolve(value)`.
- A literal UUID or `sk_…` string with a name such as `key` or `credential` fails Gitleaks. Use
  `generateId()`, or `generateApiKey()` of the `api-keys` context.

No coverage threshold applies. To find code that no test runs, use
`VITEST_LANE=all pnpm nx test modules -- --coverage`.

## 5. Putting it together — adding a feature

To add "update display name" to `users`:

1. `domain/entities/user.entity.ts`: a method for the rule.
2. `domain/ports/user-repository.port.ts`: the persistence operation, for example `rename()`.
3. `application/commands/update-user-name.ts`: the command and its handler. If other contexts must react,
   add an event and its schema in `contract/`.
4. `infrastructure/repositories/prisma-user.repository.ts`: the operation of the port.
5. `presentation/dto/`: the request DTO, and the response DTO if the shape changed.
6. `presentation/controllers/users.controller.ts`: the route.
7. `users.module.ts`: the handler in `providers`.
8. `index.ts`: the command, only if an app or a composition lib dispatches it.
9. A test, only if [When to write a test](./code-standards.md#when-to-write-a-test) names the rule: an
   entity rule in `user.entity.spec.ts`, a command rule in `users.integration.spec.ts`.
10. `pnpm codegen:full`, because the API changed.
