# Authentication and organization ownership

## Start here

Better Auth owns `/api/auth/*`. Nest owns the business API. **A Nest guard or interceptor does not run on
`/api/auth/*`.** The bridge in `apps/api/src/bootstrap/configure-http-app.ts` gives those routes their rate
limits, timeout, headers and error format.

| Responsibility                                  | Location                                                              |
| ----------------------------------------------- | --------------------------------------------------------------------- |
| Credentials, OAuth accounts, sessions           | `libs/infra/src/auth/lib/better-auth.config.ts`                       |
| Active-account checks on the auth routes        | `hooks.before` and `databaseHooks.session.create.before` in that file |
| Initial organization of a session               | `EnsurePersonalOrganizationCommand` in `organizations`                |
| Connection between Better Auth and the contexts | `apps/api/src/common/auth/authentication.module.ts`                   |
| Authentication of REST and GraphQL              | `libs/infra/src/auth/lib/better-auth.guard.ts`                        |
| Authentication of WebSocket                     | `apps/api/src/websocket/ws-auth.adapter.ts`                           |
| Permissions of the business API                 | `libs/infra/src/authorization`                                        |
| Permissions of the organization plugin          | `libs/infra/src/auth/lib/organization-access-control.ts`              |
| Events of the tables that Better Auth writes    | Triggers in `prisma/migrations/app/20260501T0000_init/init.sql`       |

The order of the guards is in [Guard chain](./architecture.md#guard-chain).

## Sign-up and sign-in

1. Better Auth checks the credentials and the account status.
2. Before it creates a session, it calls `resolveOrganizationId(userId)`, which dispatches
   `EnsurePersonalOrganizationCommand`.
3. The handler returns the earliest membership of the user, also if the user is not an owner. Without one, it
   creates a workspace and its owner. Triggers write the organization and membership events in the same
   transaction.
4. Better Auth stores the session with `activeOrganizationId` and sets the `better-auth.session_token` cookie.

A new user row also writes `users.registered` to the outbox, and its listener queues the welcome email.

- **Keep step 2 synchronous.** With a listener, a login could succeed before tenant routes work.
- The repository takes an advisory lock for the user and checks the membership again on the primary, so
  concurrent first sessions get one organization.
- The workspace and the session are not one transaction. If the session insert fails, the next sign-in uses
  the workspace again.
- The command must not publish organization events. The triggers do.

### Session renewal

A session is valid for 7 days. A request more than one day after the last renewal renews it.

| Caller                                  | Renewal                                         |
| --------------------------------------- | ----------------------------------------------- |
| REST or GraphQL with the session cookie | The response contains the new cookies           |
| REST or GraphQL with a bearer token     | Only the database row. The token stays the same |
| Sign-in with `rememberMe: false`        | None                                            |
| WebSocket connection or revalidation    | None                                            |

- A bearer client reads its token from the `set-auth-token` header of the sign-in response and sends
  `Authorization: Bearer <token>`. The API refuses the `token` field of the body, because it has no signature.
- A client that uses only WebSocket must call the API to renew the session, or the server disconnects the
  socket when the session expires.

## Authorization boundary

Two permission engines exist: Better Auth for the organization plugin routes (invitations, memberships,
custom roles), and Postgres PBAC for the business API. Both use the shared permission catalog and the same
custom roles. `organization-access-control-parity.spec.ts` compares them, but endpoint tests are still
necessary.

A change to one engine must cover invitation verification, ownership transfer, role escalation, tenant
isolation, the client API and the outbox triggers.

## Two-factor sign-in

Each user decides. It needs an authenticator app and an account with a password.

| Step                 | Request to `/api/auth/…`                                | Result                                                        |
| -------------------- | ------------------------------------------------------- | ------------------------------------------------------------- |
| Start                | `POST two-factor/enable` with `password`                | `totpURI` for the QR code and 10 backup codes, shown one time |
| Confirm              | `POST two-factor/verify-totp` with `code`               | The second factor is on                                       |
| Sign in              | `POST sign-in/email`                                    | `{ "twoFactorRedirect": true }` and no session                |
| Send the code        | `POST two-factor/verify-totp` or `verify-backup-code`   | The session                                                   |
| Get new backup codes | `POST two-factor/generate-backup-codes` with `password` | 10 new codes. The old codes do not work                       |
| Turn it off          | `POST two-factor/disable` with `password`               | The next sign-in needs only the password                      |

- One sign-in accepts 5 wrong codes. After 10 wrong codes in a row, the second factor is locked for 15
  minutes. Only a person with the correct password can cause this.
- `"trustDevice": true` in the code request skips the code in that browser for 30 days.
- A social sign-in does not ask for a code. This API does not check the settings of the provider.
- `send-otp` and `verify-otp` answer 404: there are no codes by email or SMS.
- `BETTER_AUTH_SECRET` encrypts the secret and the backup codes. If you change it, each user must set up the
  second factor again.
- Better Auth makes a session for the password and deletes it before it asks for the code. Thus the audit log
  can show `users.logged_in` and `users.logged_out` for a sign-in that did not finish.
- A password reset by email removes the second factor of an account **without a verified address**, because the
  person who set it up did not prove that the address is theirs. An account with a verified address keeps it:
  access to the mailbox alone must not remove the second factor.
- A user with a verified address who lost the app and the backup codes cannot sign in. Check who the person is,
  then run this as the database admin:

```sql
BEGIN;
DELETE FROM two_factors WHERE "userId" = '<user id>';
UPDATE users SET "twoFactorEnabled" = false WHERE id = '<user id>';
COMMIT;
```

## Banned accounts

A platform admin sends `PUT /api/v1/users/{id}/ban`, or `DELETE` on the same path to remove the ban. In one
transaction, the ban sets the status `BANNED`, deletes the sessions of the user and writes `users.banned` to the
outbox. The audit log names the admin and the user.

- The next request of the user fails, and a sign-in answers 403. An open socket closes at its next session
  check.
- An admin cannot ban their own account. The command locks both accounts and reads the caller again, so two
  admins who ban each other cannot remove the last active admin.
- The scheduler deletes an account that stays `INACTIVE`, but keeps a `BANNED` account.
- A ban does not revoke API keys, because a key belongs to the organization. If the user can have a copy, use
  `DELETE /api/v1/api-keys/{id}`.

## Accounts without a verified address

A person can sign up with the address of another person. Such an account can use its own workspace, but these
operations answer `403 email_not_verified`:

- Invite a member.
- Change the address of the account.
- Issue an API key.
- Ask for the deletion of the account, because the confirmation goes to that other person.
- Ask for the deletion of the organization, for the same reason.

Better Auth also answers `403` when the account accepts or rejects an invitation. The plugin routes are in
`VERIFIED_EMAIL_PATHS` (`better-auth.config.ts`). The client must show a "verify your address" step before these
operations.

### An email link needs the session of its account

`GET /api/auth/verify-email` verifies or changes an address only for a caller who is signed in to the account of
the link, with a cookie or a bearer token. If not, a person could register the address of another person and wait:
the click of the owner would verify the account, and a Google sign-in of the owner would then join it, while the
first person keeps the password and the session.

The table is for a request without a `callbackURL`. The first link of an address change is an exception: it works
without a session and sends the second link.

| Request                                                | Answer                 | Client                                         |
| ------------------------------------------------------ | ---------------------- | ---------------------------------------------- |
| Valid link, no session                                 | `401`, `UNAUTHORIZED`  | Ask for a sign-in, then send the same token    |
| Valid link, session of a different account             | `401`, `INVALID_USER`  | Ask for a sign-in with the account of the link |
| Verification link opened again, session of its account | `200`                  | Show the address as verified                   |
| Used address change link, session of its account       | `401`, `INVALID_TOKEN` | Start the change again                         |
| Bad or forged link                                     | `401`, `INVALID_TOKEN` | Ask for a new link                             |
| Expired link                                           | `401`, `TOKEN_EXPIRED` | Ask for a new link                             |

- The API checks the session first: a used link without a session also answers `UNAUTHORIZED`. The first link of an
  address change needs no session, so it answers `INVALID_TOKEN` when it is opened again.
- The first two answers change nothing, and the link stays valid until it expires.
- The answers `UNAUTHORIZED` and `INVALID_USER`, and `INVALID_TOKEN` for a used address change link, are JSON, also
  if the request has a `callbackURL`. The API gives them before Better Auth checks the origin of `callbackURL`, so a
  redirect there could send the browser to any site. A bad, forged or expired link redirects to `callbackURL` with
  `?error=<code>`, and so does the first link of an address change with the session of a different account. The
  emails of this API carry no `callbackURL`.
- Trade-off: a person who opens the link on a different device must sign in there first.
- **The verification ends each other session of the account**, and only the session that opened the link stays. A
  sign-in of the first person can be in progress during the password reset and get its session after it. Trade-off:
  the owner must sign in again on their other devices. A link of an address that is already verified, and an address
  change of a verified account, end no session. If two sessions open the link at the same moment, they can end each
  other: the address is verified, and the person signs in again.
- Only the link does this cleanup. A sign-in with a linked provider that confirms the address also verifies it, but it
  ends no session. A sign-in of the first person that was in progress during the reset can then stay: the owner can
  revoke it in the session list.
- The verification also removes the social accounts that are older than the password. A password newer than a social
  account comes from a reset, and only a social registration in progress during that reset can leave one.
- The API removes these sessions and accounts before it verifies the address. If one of the two steps fails, the
  request answers `500`, the address stays unverified and the same link works again. The other sessions can then be
  gone already.
- An owner who finds that a different person registered the address resets the password. The reset deletes the
  sessions, the old password, the second factor and the linked social accounts of that person. The owner then signs
  in and opens the link. A later sign-in with a provider that confirms the address links it again.
- The API removes the second factor and the social accounts in one transaction, after it stores the new password.
  If this fails, the reset answers `500`: the new password is valid, the sessions are deleted, but the second factor
  and the social accounts stay. The user must ask for a new reset link.
- One link needs no session: the first link of an address change. It goes to the current address and only sends the
  second link.

### An email change link is accepted once

`POST /api/auth/change-email` with `newEmail` starts the change. The first link goes to the current address and
confirms it. The second goes to the new address and completes it. For the limits of this route, read
[Rate Limiting](./environment.md#rate-limiting--request-body-limits).

Better Auth does not remember that a link was opened, so an old link could work again later. The API
stores a hash of the signed part of the token in `verifications`. The unique index
`verifications_used_email_change_link_idx_9e1842aa` accepts one row for a link, also for two requests at the same
time. A second request answers `401 INVALID_TOKEN`, and the user must start again.

- A link stays unused if the session cannot be read, if its account is not active, or if the browser is signed in
  to another account. The second link also stays unused if there is no session.
- After these checks, the link is used, even if the next step fails, for example because the mail queue refused
  the message. Read "A reset, verification or invitation email never arrives" in
  [Troubleshooting](./troubleshooting.md).
- The scheduler purges the record with the other expired verifications.
- A project that went to production before this index must add it in its own migration, because
  `prisma db migrate` does not apply a changed `init`.

### Delete an organization

`POST /api/auth/organization/delete` answers 404. The routes are under
`/api/v1/organizations/current/deletion` and use the active organization of the session. All of them need
`organization:delete`, except the read, which needs `organization:read`.

| Step    | Request                     | Result                                                                                                                        |
| ------- | --------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Ask     | `POST`                      | `202`. The caller gets a mail with a link, valid for 24 hours. `409 organization_deletion_scheduled` if a date already exists |
| Confirm | `POST confirm` with `token` | `200` with `deleteAfter`: now plus `ORGANIZATION_DELETION_GRACE_DAYS`                                                         |
| Read    | `GET`                       | `deleteAfter`, or `null` when nothing is scheduled. A request that is not confirmed is `null`                                 |
| Cancel  | `DELETE`                    | `204`, also when nothing is scheduled. It also makes the mailed link invalid                                                  |

- An organization has one request. A later request replaces it, also when another member sends it, and the earlier
  link stops working.
- Only the member who asked can confirm, with the same active organization. A wrong, expired, used or foreign token
  gets `422 organization_deletion_token_invalid`.
- If the queue refuses the mail, the answer is `503`. The user can ask again.
- The scheduler deletes the organization in the first daily run (02:40 UTC) after `deleteAfter`. Its files go in the
  next orphan purge.
- A cancel and the daily run lock the same row. Either the cancel wins and nothing is deleted, or the run wins and
  the cancel finds nothing.
- The schedule keeps its date when the member who confirmed it leaves or deletes the account, also when that was the
  last member.
- `organizations.deletion_scheduled` and `organizations.deletion_canceled` name the actor and `deleteAfter`, and go
  to the audit log. A deletion that the scheduler scheduled has no actor.

**An organization without members is also deleted only after the grace period.** Each day at 02:20 UTC, the scheduler
schedules the deletion of each organization that is older than one day, has no members and has no date. It replaces a
request that nobody confirmed. No user can cancel it, because nobody is a member. An operator can: read
[Stop or check the deletion of an organization](./runbook.md#13-stop-or-check-the-deletion-of-an-organization).

**The grace period changes nothing for the members.** They keep full access, no feature is suspended, and they get no
mail. The client can read `deleteAfter` and show a banner.

A project that went to production before this table must create it in its own migration, because `prisma db migrate`
does not apply a changed `init`. Then upgrade in this order:

1. Run the migration, then `db-grants`: the scheduler needs its new grants.
2. Deploy the worker. A worker of an earlier version does not know the template `organization-deletion`. If the mail
   fails there, its dead-letter queue keeps the link.
3. Deploy the scheduler, and make sure that no scheduler of the earlier version runs at 02:20 UTC. That version
   deletes the organizations without members at once and ignores `deleteAfter`. A rollback of the scheduler has the
   same effect.
4. Deploy the api.

### A session that cannot be read

The hooks of `/api/auth/*` read the session before the endpoint runs. If a request has a session cookie and the
first read finds nothing, the API reads again in a way that reports a failure. If that read fails, the
request answers `503 service_unavailable`. This includes sign-out: the session then stays valid.

## Where to read the code

1. `AuthenticationModule`: the policies that Better Auth calls.
2. `EnsurePersonalOrganizationHandler`, then `PrismaPersonalOrganizationRepository`: the decision and the lock.
3. `apps/api/e2e/organizations.e2e-spec.ts`: session wiring and outbox behaviour.
