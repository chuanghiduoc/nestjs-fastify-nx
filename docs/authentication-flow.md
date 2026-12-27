# Authentication and organization ownership

## Start here

Two request paths coexist. Better Auth owns `/api/auth/*`; Nest owns the business
API. A Nest guard does not protect Better Auth endpoints.

| Responsibility                                   | Owner                             | Entry point                                                             |
| ------------------------------------------------ | --------------------------------- | ----------------------------------------------------------------------- |
| Credentials, OAuth accounts, session persistence | Better Auth                       | `libs/infra/src/auth/lib/better-auth.config.ts`                         |
| Active-account checks on auth endpoints          | Auth adapter                      | `hooks.before` and `databaseHooks.session.create.before` in that config |
| Initial organization for a new session           | Organizations application command | `EnsurePersonalOrganizationCommand`                                     |
| Connect session creation to the command          | API composition                   | `apps/api/src/common/auth/authentication.module.ts`                     |
| Authenticate REST and GraphQL requests           | Auth guard                        | `libs/infra/src/auth/lib/better-auth.guard.ts`                          |
| Tenant business permissions                      | Authorization adapter             | `libs/infra/src/authorization`                                          |
| Organization plugin endpoint permissions         | Better Auth organization plugin   | `organization-access-control.ts`                                        |
| Durable events for auth-owned tables             | PostgreSQL triggers               | `prisma/migrations/app/20260501T0000_init/init.sql`                     |

## Sign-up and sign-in

```mermaid
sequenceDiagram
    participant Client
    participant HTTP as Fastify auth bridge
    participant Auth as Better Auth
    participant Policy as API session policy
    participant Bus as CommandBus
    participant Org as Organizations
    participant DB as PostgreSQL
    Client->>HTTP: /api/auth/sign-up/email or sign-in/email
    HTTP->>Auth: Forward request after rate limiting
    Auth->>Auth: Validate credentials and account status
    Auth->>Policy: resolveOrganizationId(userId)
    Policy->>Bus: EnsurePersonalOrganizationCommand
    Bus->>Org: Execute registered handler
    Org->>DB: Reuse earliest membership or atomically create workspace + owner
    DB->>DB: Triggers append organization and membership events
    Org-->>Auth: organizationId (through bus and policy)
    Auth->>DB: Create session with activeOrganizationId
    Auth-->>Client: Session cookie and response
```

The hook remains synchronous: a successful session must already have an initial
organization. Moving provisioning to an asynchronous listener would introduce a
window in which login succeeds but tenant endpoints cannot run.

The handler owns the default name and slug. The repository reads from the primary,
takes a per-user transaction advisory lock and checks membership again before
creating anything. Concurrent initial sessions therefore converge on one
organization. Any existing membership is reused, even a non-owner membership.

Organization and owner creation are atomic with their trigger-generated outbox
rows. They are **not** atomic with Better Auth's subsequent session insert. A
failed session insert may leave a workspace; the next attempt reuses it. The
command must not publish duplicate organization events through OutboxPublisher.

## Authenticated business request

`ApiKeyGuard` handles eligible machine routes. For session callers,
`BetterAuthGuard` loads an authoritative session, checks account status and
resolves membership. `RolesGuard` applies provider-staff roles;
`PermissionGuard` applies tenant permissions. Controllers dispatch commands or
queries after these checks. WebSocket authentication has a separate adapter in
`apps/api/src/websocket/ws-auth.adapter.ts`.

The auth HTTP bridge in `bootstrap/configure-http-app.ts` owns the rate limits, timeout, header forwarding
and error normalization needed by its hijacked responses. Nest interceptors and
guards must not be assumed to run on that path.

### Session renewal

A session lives for seven days. A request that comes more than one day after the last renewal renews
it in the database.

| Caller                                  | Renewal                                                     |
| --------------------------------------- | ----------------------------------------------------------- |
| REST or GraphQL with the session cookie | The guard sends the renewed cookies in the same response    |
| REST or GraphQL with a bearer token     | The database row only. The token stays the same             |
| Sign-in with `rememberMe: false`        | None                                                        |
| WebSocket connect or revalidation       | None. An open socket alone does not keep the session active |

A bearer client reads its token from the `set-auth-token` response header of the sign-in. Send that
value in `Authorization: Bearer <token>`. The value carries a signature. The API refuses the `token`
field of the response body, because it has no signature.

A client that uses only WebSocket must call the API to renew the session. Without a call, the server
disconnects the socket when the session expires.

## Authorization boundary

Better Auth owns the organization-plugin mutations, including invitations and memberships. The
business endpoints use Postgres PBAC. Both engines derive the system roles from the shared
permission catalog and use the same custom-role representation.
`organization-access-control-parity.spec.ts` checks the catalog and the serialization parity.
Endpoint and authorization tests are still necessary for runtime behavior.

Personal-workspace provisioning belongs to the Organizations module. The organization
plugin endpoints stay with Better Auth, so there are two permission engines. A migration to one
engine must account for invitation verification, ownership transfer, role escalation, tenant
isolation, client API contracts and the existing outbox triggers.

## Two-factor sign-in

Each user decides to use a second factor. It needs an authenticator app and an account with a
password. The routes are the routes of the Better Auth `two-factor` plugin.

| Step                 | Request                                                           | Result                                                        |
| -------------------- | ----------------------------------------------------------------- | ------------------------------------------------------------- |
| Start                | `POST /api/auth/two-factor/enable` with `password`                | `totpURI` for the QR code and 10 backup codes, shown one time |
| Confirm              | `POST /api/auth/two-factor/verify-totp` with `code`               | The second factor is on                                       |
| Sign in              | `POST /api/auth/sign-in/email`                                    | `{ "twoFactorRedirect": true }` and no session                |
| Send the code        | `POST /api/auth/two-factor/verify-totp` or `verify-backup-code`   | The session                                                   |
| Get new backup codes | `POST /api/auth/two-factor/generate-backup-codes` with `password` | 10 new codes. The old codes do not work                       |
| Turn it off          | `POST /api/auth/two-factor/disable` with `password`               | The next sign-in needs only the password                      |

- One sign-in accepts 5 wrong codes. After 10 wrong codes in a row, the second factor of the account
  is locked for 15 minutes. A person needs the correct password to cause this.
- With `"trustDevice": true` in the code request, the browser does not ask for a code for 30 days.
- A sign-in with Google, GitHub or Facebook does not ask for a code. The settings of the provider
  account decide if a second factor is necessary, and this API does not check them.
- Codes by email or SMS are not available. `send-otp` and `verify-otp` answer 404.
- The database keeps the secret and the backup codes encrypted with `BETTER_AUTH_SECRET`. A change of
  that secret makes them unreadable, and each user must set up the second factor again.
- Better Auth makes a session for the password and deletes it before it asks for the code. Because of
  this, the audit log can show `users.logged_in` and `users.logged_out` for a sign-in that did not
  finish.
- A user who lost the app and the backup codes cannot sign in. Check who the person is, then run this
  SQL as the database admin:

```sql
BEGIN;
DELETE FROM two_factors WHERE "userId" = '<user id>';
UPDATE users SET "twoFactorEnabled" = false WHERE id = '<user id>';
COMMIT;
```

## Banned accounts

A platform admin bans an account with `PUT /api/v1/users/{id}/ban` and removes the ban with
`DELETE /api/v1/users/{id}/ban`. The ban sets the status to `BANNED`, deletes each session of the
user and writes `users.banned` to the outbox, in one transaction. The audit log names the admin and
the user.

- The next request of the user fails, and a new sign-in answers 403. An open socket closes when the
  server checks its session again.
- An admin cannot ban their own account. The command locks both accounts and reads the caller again,
  so two admins who ban each other at the same time cannot remove the last active admin.
- `BANNED` is not `INACTIVE`. The scheduler deletes an account that stays `INACTIVE`, but it keeps a
  banned account.
- An API key belongs to the organization, not to the user who created it. A ban does not revoke the
  key. If the user can have a copy, revoke it with `DELETE /api/v1/api-keys/{id}`.

## Accounts without a verified address

A person can sign up with an address that belongs to another person. Such an account can use its own
workspace, but it cannot do an operation that reaches another person or outlives the account. The API
answers `403 email_not_verified` for these operations:

- Invite a member.
- Change the address of the account.
- Issue an API key.
- Ask for the deletion of the account, because the confirmation message would go to that other
  person. Such an account verifies its address first.

Better Auth itself also answers `403` when such an account accepts or rejects an invitation.

The list of the plugin routes is `VERIFIED_EMAIL_PATHS` in `libs/infra/src/auth/lib/better-auth.config.ts`.
The client must show the "verify your address" step before it shows these operations.

### An email change link is accepted once

An email change takes two links. The first reaches the old address and confirms the change. The second
reaches the new address and completes it. Better Auth checks the signature, the expiry and that the new
address is free. It does not remember that a link was opened, so a link worked again after the account
had changed its address back.

The API records a link the first time a request opens it. The record is a hash of the signed part of the
token, because different spellings of one signature are all valid. A request that opens the same link again
answers `401 INVALID_TOKEN`, and the user has to ask for a new email change. This also holds when two
requests open the link at the same time: the record is a row in `verifications`, and the unique index
`verifications_used_email_change_link_idx_9e1842aa` in the init migration accepts one row for a link.

A link stays unused when the session cannot be read, when the account of the session is not active, or
when the browser is signed in to another account. After these checks, a link counts as opened even
when the step after it fails, for example when the message for the next
step could not be queued (see "A reset, verification or invitation email never arrives" in
`troubleshooting.md`). The user then has to start the change again. The purge of the scheduler removes
the record with the other expired verifications. A project that went to production before this index
adds it in a migration of its own, because `prisma db migrate` does not apply a changed `init`.

The request `POST /api/auth/change-email` names the proposed address in `newEmail`. It is covered by
the strict network limit, and, like the routes that send mail, it has a per-route account bucket of
`AUTH_RATE_LIMIT_MAX` per `AUTH_RATE_LIMIT_WINDOW_MS` for one normalized `newEmail` (trimmed and
lower-cased). That bucket counts every request that names the address, whether the request succeeds
or not. The confirmation message ("Confirm your email change") goes to the current verified address.
Only after that link is opened does the verification message ("Verify your email") go to the proposed
address. The variables are described in
[environment.md](./environment.md#rate-limiting--request-body-limits).

### A session that cannot be read

Every request to `/api/auth/*` passes the policy hooks of the API before Better Auth runs its
endpoint, and the hooks read the session. When the first read finds nothing and the request carries a
session cookie, the session is read once more, in the way that reports a failure instead of returning
nothing. A request whose session cannot be read answers `503 service_unavailable`. Sign-out behaves
the same way: while the session cannot be read it answers `503`, and the session stays valid.

## Where to read the code

1. `AuthenticationModule`: the business policy that session creation calls.
2. `EnsurePersonalOrganizationHandler`: the provisioning decision.
3. `PrismaPersonalOrganizationRepository`: concurrency and persistence.
4. Its integration suite: creation, reuse, concurrency and rollback.
5. `apps/api/e2e/organizations.e2e-spec.ts`: session wiring and outbox behavior.
