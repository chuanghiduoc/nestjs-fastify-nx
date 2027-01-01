# Contributor gotchas

Failure modes that are easy to cause and hard to see in a code review. Each entry gives the trap, the mechanism, and what not to "fix".

- [Nx and TypeScript](#nx-and-typescript)
- [Dependencies](#dependencies)
- [Images](#images)
- [HTTP layer and `main.ts`](#http-layer-and-maints)
- [Authorization](#authorization)
- [Better Auth](#better-auth)
- [Auth rate limits](#auth-rate-limits)
- [Runtime credentials](#runtime-credentials)
- [Database access](#database-access)
- [Outbox](#outbox)
- [Queues, scheduler and metrics](#queues-scheduler-and-metrics)

## Nx and TypeScript

- `project.json` is partial. Run `pnpm nx show project <name> --json` for the resolved config.
- If `nx show projects` does not list a new lib, run `pnpm nx reset`.
- `codegen-app.module.ts` (`apps/api/src/common/swagger/`) is the HTTP-only module of the spec export. Add each new feature module to it and to `AppModule`. Do not add Socket.io, GraphQL, Sentry or Metrics: their providers leak resources or fail in CI.
- There are no `paths` and no `baseUrl`: `@nestjs-fastify-nx/*` resolves through pnpm workspace links. Do not add a second strategy. A new package needs `pnpm install`. A new folder module does not.
- Child tsconfigs inherit all compiler options from `tsconfig.base.json` (`module: esnext`, `moduleResolution: bundler`). Do not duplicate options. Do not use `node`, `node10` or `commonjs`: TypeScript 7 removed them, and webpack does not need them.
- `isolatedModules` is on, so a type-only import must use `import type`.
- `typecheck` runs TypeScript 7 (`@typescript/native`), while the package `typescript` is an alias of 6.x for `typescript-eslint`, Orval and Vite. Both ship a `tsc` bin. If a typecheck is slow, make sure that `node_modules/.bin/tsc` points at `@typescript/native`.
- The migration app has an empty boundary allow-list on purpose. Do not import domain code there.

## Dependencies

- **Do not update the major of `webpack-cli` (7.x) or `typescript` (6.x).** `@nx/webpack` accepts `webpack-cli` 5 to 7, and `strictPeerDependencies` makes a newer one fail the install. TypeScript 7 crashes `typescript-eslint`. Remove the ignore in `.github/dependabot.yml` only when `typescript-eslint` and `@nx/js` both declare 7.x in their `typescript` peer range.
- **`fastify` has an override so that the workspace installs one copy.** `@nestjs/platform-fastify` pins an exact version. With two copies, `typecheck` fails with `FastifyInstance` types that do not match. When you update `fastify`, also move the lower limit of the override, then run `pnpm nx run api:e2e`.
- **Overrides live in `pnpm-workspace.yaml`**, not in `package.json#pnpm`.
  - An override is the only way to patch a dependency that a parent pins exactly.
  - Key it by its parent (`parent>package`) when only that parent holds the old version.
  - Cap it below the next major, never an open `>=`. An open range can select a major with other peers and break each `pnpm install` that updates the lockfile. `--frozen-lockfile` in CI hides this.
  - Remove it when `pnpm audit` stays clean without it. Trivy can still flag the declared range of a transitive package: that is a scanner artifact.
- **`peerDependencyRules.allowedVersions` only accepts a stale peer range.** It does not change what is installed. The repository has no entry. Key an entry as `parent>peer`, justify it with a green `lint test build typecheck` and `api:e2e`, and delete it when upstream declares the range.
- **`minimumReleaseAge: 1440` skips a release younger than 24 hours.** After `nx migrate`, `pnpm install` then leaves the lockfile behind `package.json` and still exits 0. Always finish with `pnpm install --frozen-lockfile`, which finds the drift.
- `lefthook` bundles a Go binary. Only a new [lefthook release](https://github.com/evilmartians/lefthook/releases) patches a CVE of the Go standard library.
- After an update, make sure that `pnpm nx run-many -t build` does not write the full workspace lockfile into `dist/apps/<app>/`.

## Images

- **Never import a `devDependency` statically from a runtime path.** The generated `package.json` holds only root `dependencies`, and the image installs with `--prod`, so the container crashes on boot with `MODULE_NOT_FOUND`. A gate such as `if (!isProduction)` stops the call, not the module load.
  - Use `await import('<devDep>')` inside the dev-only function, and add the package to `devRuntimeDependencies` in the `webpack.config.js` of the app, so that the dev image installs it. Example: `mergeBetterAuthSpec` in `swagger.config.ts`.
  - The CI job `docker-smoke` boots the dev stack. Unit and e2e tests cannot find this error. Boot the production image one time when you change the static imports of `main.ts`.
- **Runtime `node_modules` install from the workspace lockfile**, with `--prod --no-frozen-lockfile --config.auto-install-peers=false`. Do not use the pruned lockfile of an app: it includes optional peers, so `better-auth` pulls `vitest`, `vite` and `sass`. `strict-peer-dependencies=false` is there because `@prisma/orm-toolchain` needs `@prisma/cli-engine` only for the CLI.
- **Keep `NX_NO_CLOUD=true`, `NX_CACHE_DIRECTORY` and `NX_WORKSPACE_DATA_DIRECTORY` in the Dockerfile.** Without the paths, Nx writes to `~/.nx/`, which no cache mount covers. A connected cloud adds 30–70 s to each `nx` call.

## HTTP layer and `main.ts`

- **Client error output is allowlisted, never copied from the thrown error.** Every 5xx is generic in every environment, on each surface: REST, direct Fastify, Better Auth, GraphQL, WebSocket handshakes and Bull Board. A `messageKey` does not bypass the masking. Read [error-handling.md](./error-handling.md).
- **An `onSend` hook normalizes Fastify errors.** `applyFastifyProblemDetailsHook()` rewrites each response with status 400 or more to RFC 9457. Do not call `setErrorHandler` on the root scope: NestJS installs one, and a second one loses i18n and the CLS context and triggers FSTWRN004.
- **A plugin with its own scope can install its own error handler.** `@bull-board/fastify` does, and it turns an error without `statusCode` into a 500. `createBullBoardPlugin` overrides it. Check each new third-party plugin for `setErrorHandler`.
- **CSP is strict, except for `/api/admin/queues`.** Do not add `'unsafe-inline'` to the global policy. Scope an exception to its path in `configure-http-app.ts`.
- **`registerOriginCheck` answers 403 to a cross-site write from a browser** (`Sec-Fetch-Site`, or an `Origin` that is not in `CORS_ORIGINS` and not the request host). A client that sends neither header passes. `/api/auth/` is exempt: Better Auth has its own check. A new browser front end on another origin needs its origin in `CORS_ORIGINS`, also with a bearer token.
- **Each global guard or interceptor must bypass `ws`.** The five `APP_GUARD`s and `TimeoutInterceptor` also run on `@SubscribeMessage` handlers. Return early on `context.getType() === 'ws'`, or the throttler throws `res.header is not a function` on every message.
  - `createWsAuthMiddleware` validates the session cookie, the handshake rate and the connections per IP. `applyWsMessageRateLimit` limits the messages of a socket (`WS_MESSAGE_RATE_LIMIT_MAX`, `WS_MESSAGE_RATE_LIMIT_WINDOW_MS`). `@Throttle` has no effect on a ws handler.
  - Two exceptions: `RolesGuard` applies `@Roles()` to the user of the socket, and `PermissionGuard` refuses each ws handler with `@RequirePermission()`.
- **GraphQL documents are limited before any guard runs** (`graphql.module.ts`), because guards run one time for each alias: `GRAPHQL_MAX_QUERY_TOKENS` (2000), `GRAPHQL_MAX_QUERY_SELECTIONS` (500, a fragment counts at each spread) and `GRAPHQL_MAX_QUERY_ALIASES` (30).
  - Keep `validationRules` a static array: Mercurius refuses a function while its query cache is on.
  - A JSON-encoded document never passes the lexer, so the validation rule, not the token limit, stops it.
- **Build each Redis client of the request path with `createApiRedis`.** It sets a reply timeout of 1 s (`API_REDIS_REPLY_TIMEOUT_MS`) and drops a silent socket. Without it, a Redis that accepts connections but does not answer holds every caller.
  - The throttler (`THROTTLER_FAIL_OPEN`), idempotency and the WebSocket lease fail open. The auth account bucket follows `AUTH_RATE_LIMIT_FAIL_OPEN`. Bull Board fails closed.
  - A command that timed out can still have run: an idempotency lock then stays pending until `IDEMPOTENCY_LOCK_TTL_SECONDS`.
  - Never use the factory for pub/sub or BullMQ: these connections legitimately wait longer.
- **Bull Board: 10 wrong passwords in a minute block the network**, valid credentials included, until the window ends. Do not let a correct password through: the limit would then stop no guesser. An unreachable Redis answers `503`.
- **`injectDatabasePassword` must keep `encodeURIComponent`.** The URL setter does not encode a literal `%`, and the database then refuses the password. `apps/migration/src/lib/deploy-helpers.ts` holds a deliberate copy: change both. A DSN with several hosts passes through unchanged.
- **Each app validates only the variables that it reads.** If two apps read a variable, put its production check in `libs/shared/src/lib/env-schema.ts` and call it from both. If one misses it, that process starts and fails later.
- **Health and metrics**: read [Observability](./observability.md#health) before you add a health indicator or a metric that reads shared state. Do not add a deep check to `/health/ready`. Use `withTimeout` from `@nestjs-fastify-nx/shared` for a probe. It limits the wait and does not cancel the work.
- **`MetricsIpAllowGuard` reads `socket.remoteAddress`**, because `req.ip` can be spoofed. `METRICS_ALLOW_CIDRS` is a comma-separated list. Loopback is always allowed, so an empty list means loopback only. In Kubernetes, add the pod CIDR.

## Authorization

- **Two axes that must not be mixed.**
  - **Platform**: `User.role` (`ADMIN`/`USER`) with `@Roles()`. It is the staff of the provider. Use it only for back-office routes that span tenants.
  - **Organization**: permissions of `(user, activeOrganization)` with `@RequirePermission()`. Every tenant-facing endpoint uses it.
  - `@Roles('ADMIN')` on a tenant endpoint locks out the organization owner **and** lets the staff read another tenant.
- `users` has no row-level security. The `memberships.some` join in `PrismaMemberRepository.findAllCursor` is the only protection against a cross-tenant member list. Never drop it.
- **Read the caller with `@CurrentUser()`** from `@nestjs-fastify-nx/infra/auth`, in REST and GraphQL. Do not mark GraphQL `me` as `@Public()`: it then returns null for a signed-in user.
- **Each resource declares its permissions in one file**, `libs/shared/src/lib/permission-catalog/<resource>.ts`.
  - `owner` holds each permission. `admin` holds each one except `organization:delete`. `resourceOwner` lists the actions of a member on their own row. `nonMember` lists the actions without a membership.
  - `organization_roles.permission` stores the type and the actions, so a new name is a data migration.
  - `scope` selects the filter: `organization` (`organizationId`), `organization_self` (tenant **and** caller), `self` (caller only), `global` (platform-wide).
- **Two engines must stay in step**: the access-control plugin of Better Auth for `/api/auth/organization/*`, and `PostgresPbacAdapter` for `/api/v1/*`. Both derive from `SYSTEM_ROLE_PERMISSIONS` and use `groupPermissionsByResource` and `parsePermissionStatements`. Never implement that JSON shape again. `organization-access-control-parity.spec.ts` checks them.
  - Better Auth says `invitation:create` and `member:delete` for `member:invite` and `member:remove`. For another permission with a different name, add it to `AUTH_ACTIONS`.
- **A caller cannot give a role that holds more than the caller.** `guardOrganizationRequest` answers 403 `organization_role_exceeds_grant`. The rules are in `modules/organizations` (`application/organization-policy.ts`). The policy receives the client of the auth mutation so that its locks stay in that transaction: do not give it `PrismaService`.
- **A caller cannot act on a member or a stored role that holds more than the caller.** The same 403 stops the removal or the role change of such a member, and the change or the deletion of such a role. This check never stops an owner, or a caller on their own membership. The necessary permission and the limit on the new role still apply there.
  - The permission `member:remove` or `member:update` alone is thus not sufficient: a custom role that removes plain members must also hold the permissions of `member`.
  - `removedMember` in `organization-request-guard.ts` reads `memberIdOrEmail` as Better Auth does: an email if the value contains `@`, changed to lowercase, else an id. `lockMember` then searches with that value. If the two searches differ, a caller can bypass the check. Known limit: a member who joins in the milliseconds between the two searches is not checked when the request names an email.
  - `lockMember` locks the row before the check, so that a promotion that commits at the same time counts. Read the role of the caller again after the lock, because the caller can lose it during the wait. Lock only the target, after the lock of `lockMemberRemoval`. An owner needs no check and takes no row lock.
  - Refuse a caller who is not a member, and do not leave it to Better Auth: it reads the membership again later, and an invitation that the caller accepts in between would skip the check.
  - `PATCH` and `DELETE /api/v1/organizations/current/roles/{role}` call `assertHoldsRole` of the same policy. Do not replace it with `permissionsFor()`: that list has no statements that only Better Auth uses, such as `ac:update`.
- **A read of the plugin needs the permission of the API.** The plugin checks only the membership. `ORGANIZATION_READS` adds the permission. When Better Auth adds a GET endpoint, `organization-request-guard.spec.ts` fails until you list it.
- **An invitation loses its effect when the inviter can no longer give its role.** `assertCanAcceptInvitation` answers `invitation_not_grantable`. Another member must invite again.
- **`resend: true` on `invite-member` creates a new invitation** from the current inviter with the requested role. It keeps the team of the pending one when the request names no `teamId`.
- **Machine clients** need `@AllowApiKey()` on the route, and `resolveOrganizationId(user, apiKey)` for the tenant.
- **`PostgresPbacAdapter` resolves a membership one time per request.** A handler that changes the membership of the caller must not rely on a later `check` in the same request. Outside a CLS context (socket.io, the scheduler, a worker job without `cls.run`), each call reads the database.

### Rules that triggers keep

- **A role that a member holds must exist in `organization_roles`.** `members.role` is a comma-separated list, so no foreign key can check it. `members_role_defined` refuses an undefined role, and `organization_roles_unheld` refuses to delete or rename a role in use.
  - An application check cannot close this race, because Better Auth assigns roles outside the API transaction.
  - The API answers 404 `organization_role_not_found` or 409 `organization_role_in_use`, also when a pending invitation names the role.
  - A test fixture must create the role row first. The system role names in the SQL must match `SYSTEM_ROLES`.
- **An organization with other members keeps an owner.** The deferred `members_owner_retained` refuses a commit without one, also after the cascade of a deleted user. Account deletion answers `409 organization_owner_required`.
  - When the last member goes, it deletes the pending invitations and revokes the API keys, without an `api_keys.revoked` event.
  - It permits an organization without members, so it cannot stop two owners who leave at the same time. Keep the advisory lock of `lockMemberRemoval`: the second request then answers 400, or 403 if the first one removed its caller. A lock on the `organizations` row can deadlock.
- **`api_keys_issuer_is_member` refuses a key of an issuer who is not a member.** Keep it an `AFTER` trigger whose name sorts after the foreign keys, or it can deadlock with an account deletion. A fixture needs a member as `createdById`.

## Better Auth

- **`/api/auth/*` bypasses the NestJS pipeline** with `reply.hijack()` in `better-auth-route-handler.ts`, because the global validation pipe consumes the body. Do the same for a new auth endpoint.
- **An organization mutation that has more than one write, or that reports an event, runs in one transaction.** `prismaAdapter` commits each write alone, and an event without a transaction has [no actor](#outbox). When Better Auth or a plugin adds such an endpoint, add it to `ORGANIZATION_MUTATIONS` and to `runMutationsInTransactions`. Do not add `add-team-member`: Better Auth handles a duplicate insert there, and PostgreSQL refuses each statement after a failed one.
- **The session lookup is one SQL statement** (`session-lookup-adapter.ts`). If you add a field to the user or the session, add it there too. Its integration spec finds a missing field.
- **`hooks.before` must resolve the session through `resolveRequestSession`.** `getAuthoritativeSessionFromCtx(ctx)` alone never sees a bearer session.
- **The front end owns the pages of the email flows, and the API validates.** Links point at `FRONTEND_BASE_URL`, which is required in production. The pages are in [architecture.md](./architecture.md#tokenized-email-flows-password-reset-email-verify-account-delete). An invitation links to `/accept-invitation?id=<invitationId>`, and the page sends `POST /api/auth/organization/accept-invitation { invitationId }`.
- **`POST /api/auth/organization/delete` answers 404 on purpose.** With it, a stolen cookie deletes an organization in one request. Do not turn it on again: the routes under `/api/v1/organizations/current/deletion` need a mailed link and wait for a grace period. Read [Delete an organization](./authentication-flow.md#delete-an-organization).
- **An invitation needs a verified mailbox.** The ids come from the database, so Better Auth treats them as guessable. Do not "fix" the 403 with `requireEmailVerificationOnInvitation: false`: verify the mailbox. Sign-in does not wait for the verification.
- **A verification link needs the session of its account** (`email-change-link.ts`). Do not remove the 401 to make the link work on each device: a person can register the address of another person, and the click of the owner then verifies the account of that person. Read [Authentication](./authentication-flow.md#an-email-link-needs-the-session-of-its-account).
- **A failed enqueue of an auth email does not show in the response.** Better Auth swallows the error of most callbacks and answers 200. Only `send-verification-email` answers 500.
  - Send each email with a secret link through `TransactionalEmails` from `@nestjs-fastify-nx/infra/auth`. It holds the layout, escapes the greeting name and the link, and uses `createAuthMailDispatcher`. **Escape each value in `args` with `escapeHtml`**, but not `subjectArgs`: a subject is plain text. Add the template to `SECRET_LINK_EMAIL_TEMPLATES`, or the dead-letter queue keeps the link.
  - `createAuthMailDispatcher` logs `Auth email was not queued` and reports to Sentry. Never call `nodemailer` from the API.
  - Log only the template and the error class: an ioredis reply error holds the full job, link included, in `command.args`.

## Auth rate limits

`auth-rate-limits.ts` limits `/api/auth/*` with `@fastify/rate-limit`. The routes, variables and defaults are in [environment.md](./environment.md#rate-limiting--request-body-limits). These properties are deliberate:

- **STRICT counts each network, LOOSE counts each session.** STRICT is for `STRICT_RATE_LIMITED_AUTH_PATHS` (`AUTH_IP_RATE_LIMIT_MAX`). LOOSE is for the other routes (`AUTH_SESSION_RATE_LIMIT_MAX`): its key is a hash of the session token, or the network without a token. A network is the IPv4 address or the IPv6 /64.
- **A LOOSE token counts only if Better Auth signed it.** `readSessionToken` runs the bearer hook and the signed-cookie reader of Better Auth, with its secret. Do not parse the token by hand: a gateway that adds its own JWT would put all users in one bucket, and a second spelling of a token would get a second budget.
- **One client can hold many signed tokens**, because each sign-in gives one and sign-out does not end the signature. `AUTH_SESSION_NETWORK_RATE_LIMIT_MAX` is the ceiling of a network over all LOOSE routes. A new route that sends mail, or that checks a credential without a session, goes in `NETWORK_LIMITED_LOOSE_AUTH_PATHS`, which ignores the token.
- **The ceiling runs first and uses `createRateLimit()`, not `rateLimit()`.** `@fastify/rate-limit` runs `rateLimit()` one time for each request, so a second one on a route does nothing. `createRateLimit()` puts no route in its Redis key, so its key generator needs its own prefix. A refusal by the other limit gives the request back to the ceiling, or one looping client blocks its whole office.
- **One account bucket for each route and address** (`AUTH_RATE_LIMIT_MAX`), for `MAILBOX_LIMITED_PATHS`. It is in shared Redis, so a change of IP does not help. The address is `email`, or `newEmail` on `change-email`.
- **Match the resolved route** (`req.routeOptions?.url`), not `req.url`. Percent-encoding (`/sign-in/%65mail`) or a trailing slash bypasses a string check.
- **Keep the network limiter in `onRequest` and the account bucket in `preHandler`.** A blocked network then cannot lock more accounts.
- **Only a successful sign-in clears its bucket.** A full bucket also refuses the correct password. Accepted trade-off: each sign-in of the owner gives a guesser a new budget.
- **A browser with a valid `known_device` cookie has its own sign-in bucket**, so a guesser cannot lock the owner out. The cookie never replaces the password. The handler removes it before Better Auth reads the request, because Better Auth refuses a cookie without an `Origin`, and native clients send none.
- **A path that is not canonical (`..`, `%2e%2e`, `\\`) answers 404.** A `Host` that is not a plain `host[:port]`, or an `X-Forwarded-Proto` other than `http`/`https`, answers 400. Better Auth normalizes the URL itself, so such a request can reach a credential endpoint through the LOOSE limit.
- **Keep the limiter of Better Auth off.** Without a single-hop `X-Forwarded-For`, it puts all clients in one bucket.
- **Register the limits before `betterAuthHandler`**: `reply.hijack()` skips the `ThrottlerGuard`.

## Runtime credentials

`docker/postgres/provision-runtime-roles.sh` creates `api_user`, `worker_user` and `scheduler_user`, all `NOBYPASSRLS`. The script is the inventory of what each process can reach. The full split, with Redis and Garage, is in [security.md](./security.md).

- **A scheduler task that touches a new table needs a `GRANT` in the script.** New tables give the scheduler only `MAINTAIN`. The failure is `permission denied for table …`. `apps/scheduler/src/app/app.module.integration.spec.ts` runs each `@Cron()` method as `scheduler_user`: seed a row that your job must process, or the spec does not find the error.
- **A new table with row-level security needs two policies in `contract.prisma`**: the tenant policy, and `<table>_system_access` for the role `system_access`. The script puts the scheduler in that role. Without the second policy, the scheduler reads zero rows and gets no error; `tenant-policies.integration.spec.ts` finds it.
- **The script never creates a table, a policy or another object of the schema.** `prisma db migrate` compares the database with the contract and refuses each later migration if it finds an undeclared policy.
- **An idle transaction ends after 40 s.** The limit must stay above `DATABASE_TX_TIMEOUT_MS` and `OUTBOX_TX_TIMEOUT_MS` (30 s).
- **`ALTER DEFAULT PRIVILEGES` is additive.** To tighten a grant, also emit the `REVOKE`. If you do not, an existing deployment keeps the old privilege.
- **A cascading delete needs no privilege on the child table.** Do not widen a grant for it. An `INSERT` into partitioned `audit_logs` is checked on the parent only.
- **Row-level security on a partitioned table does not cover its partitions.** `ensure_audit_log_partition` enables it on each partition without a policy, so direct access is refused. Do not create a partition by hand, and do the same for a new partitioned table.
- **Dev uses these roles too.** A superuser bypasses each policy, so do not connect the apps as one. In an e2e spec, `ctx.prisma` is the admin connection: use it only to add rows and to read the result.

## Database access

- **Use `writeTarget()` and `readTarget()`**, never `prisma.db` or `prisma.dbRead`: only the accessors join the transaction of `TRANSACTION_PORT`. `prisma.transaction()` throws when you nest it. Which one to use is in [Read Replica Routing](./code-standards.md#read-replica-routing).
- **A table with row-level security needs `runTenantScoped(fn, { readOnly })`**: `stored_files`, `notifications`, `feature_flags`, `organization_deletions` and `audit_logs`. The plain accessors return zero rows and no error.
  - It throws `organization_context_required` when there is no organization and no system scope.
  - A job or a listener declares its scope with `runInOrganization(organizationId, fn)` or `runAsSystem(fn)`. `EventBusService` does this for each listener. `runAsSystem` does not bypass row-level security.
  - Keep the explicit `organizationId` predicates: the scheduler can reach every organization.

## Outbox

For its purpose, read [What the outbox is for](./code-standards.md#what-the-outbox-is-for). For the variables, read [environment.md](./environment.md#eventing--outbox).

**Two write paths. Never `eventEmitter.emit()` or `queue.add()` in a command handler.**

1. **A PostgreSQL trigger** in `prisma/migrations/app/20260501T0000_init/init.sql`, for a table that Better Auth writes: `users.registered`, `users.logged_in`, `users.logged_out` and each `organizations.*` event except `organizations.deletion_scheduled` and `organizations.deletion_canceled`. Better Auth commits outside the Nest request, so only a trigger sees each change. A table that has two writers (teams, invitations) also needs a trigger.
   - `organizations.deleted` leaves `outbox_events.organizationId` NULL.
   - `member_removed` and `team_deleted` are skipped when the parent organization is deleted.
   - **Write these tables in a transaction, or the event does not say who made the change.** The triggers read `actorId` from the setting `app.actor_id`, which ends with the transaction. `PrismaService.transaction()` sets it from the session of the request, and `requestPolicyHook` sets it for Better Auth. Never set it for the connection: the next request on that connection gets the wrong actor.
   - An event has no `actorId` when an API key or the system made the change. The system is a scheduler purge, a personal organization that a sign-in creates, and direct SQL.
   - `organizations.role_changed` holds `permissions` and `previousPermissions` as the text of `organization_roles.permission`. Read them with `parsePermissionStatements`.
2. **`EventPublisherPort`** (`publish`, `publishAll`), inside the callback of `transaction()`. Use it for each event of a command handler.

A new event:

- Put the name in `DOMAIN_EVENTS`. Stored rows outlive the deploy, so the name is a published contract. `domain-events.spec.ts` compares it with the trigger SQL.
- A listener receives a plain `DomainEvent`, not the class instance. Read the payload with `safeParse` and the schema in the `contract` of the publisher. A cast compiles and loses data silently.

The relay (`OutboxRelayService`):

- `OUTBOX_TX_TIMEOUT_MS` limits only the claim. `OUTBOX_DISPATCH_TIMEOUT_MS` limits one listener. A listener that timed out still runs, so its row is not claimed again until it settles.
- **Keep the backoff in the claim statement** (`nextAttemptAt`), not in the error handler: it must survive a relay that dies. Without backoff, an outage of 10 s uses all attempts of every pending event.
- **Rows parked by a schema version** are revived by the leader when it takes over, then each minute, and only if it can read them. Do not move this to `onApplicationBootstrap`: the old relay still leads then, and parks more rows later.
- **The claim orders by `(createdAt, id)`.** An index without `id`, or with `processedAt` first, sorts all pending rows on each claim. The indexes are partial (`where:` in `contract.prisma`). Prisma adds a hash of the condition to the name, so a new condition changes the name.
- If events do not move, check that the relay runs. If the claim holds its locks too long, decrease `OUTBOX_BATCH_SIZE`.

## Queues, scheduler and metrics

- **A custom `jobId` must not contain `:`.** BullMQ throws `Custom Id cannot contain :`, often only in a `failed` handler or a background log line. Use `<purpose>__<discriminator>`, for example `dlq__${originalJobId}`.
- **Put the `correlationId` of the request on `job.data`** (`ClsService.get(REQUEST_CONTEXT_KEYS.correlationId)`). Jobs from the outbox have the `eventId` in the `jobId` instead. Auth emails have none.
- **Never start a queue consumer before the application has bootstrapped.** `CqrsModule` registers the handlers in
  `onApplicationBootstrap`. A worker that starts in `onModuleInit`, the default of `@nestjs/bullmq`, takes the waiting
  jobs too early, and each of them loses an attempt to `No handler found for the command`.
  - `RedisQueueModule` sets `manualRegistration`. The `AppModule` class of the api and of the worker calls
    `QueueConsumers.start()` in `onApplicationBootstrap`, which Nest runs last. Do not move the call to a provider or
    to another module.
  - An app that gets its first `@Processor` or `@QueueEventsListener` needs the same call. Without it, the class
    receives nothing and no error appears.
  - A processor extends `QueueProcessor` and returns its validated `concurrency`. The decorator option is only a
    seed: it is read before `ConfigModule` parses `.env`. In `onApplicationBootstrap` of a processor, `this.worker`
    does not exist yet.
- **Run each cron job through `LeaderJobRunner.run(label, job)`.** `@nestjs/schedule` does not stop overlapping runs. The runner skips the job when this replica is not the leader or when the label still runs. Each job needs its own label. `cron-jobs.spec.ts` checks this.
  - `HeartbeatTask` is not a job: it probes the database pool of its replica, so it runs on each one.
  - On shutdown, the runner waits up to 20 s for the running jobs.
- **The scheduler creates the missing `audit_logs` partitions at bootstrap**, tries again each minute until it succeeds one time, then runs each five minutes. An audit event that fails before that stays in the outbox.
- **Collect the Node default metrics one time per process.** Do not move `collectDefaultMetrics` into `onModuleInit`: its GC observer cannot be disconnected and leaks.
- **Gate a metric of global state on `leader.isLeader()`**, and reset the gauge on `leader.onLeadershipLost()`.
