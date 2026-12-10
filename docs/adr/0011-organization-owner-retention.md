# ADR-0011: Owner retention and account status are enforced outside the Better Auth endpoints

- **Status**: Accepted
- **Date**: 2026-12-10

## Context

Better Auth owns the organization endpoints (`/api/auth/organization/*`) and the
account endpoints (`/api/auth/delete-user`). Two gaps followed from leaving the
rules to those endpoints:

- **Owner retention was a read followed by a separate write.** `update-member-role`,
  `remove-member` and `leave` count the owners and then write in another statement,
  with no lock, so two owners stepping down together could both pass. `delete-user`
  and the scheduler's inactive-user purge did not count owners at all: the only
  owner could delete their account and leave the other members in an organization
  nobody could administer.
- **The status check read the wrong request.** The application `hooks.before`
  runs before plugin hooks apply their header changes, so it resolved the session
  from the cookie only. A session presented as `Authorization: Bearer` reached
  every Better Auth route without the `ACTIVE` check.

## Decision

1. **An organization that still has other members keeps an owner, and the
   database enforces it.** `members_owner_retained` is a deferred constraint
   trigger on `members` (`DELETE`, `UPDATE OF role`). At commit it locks the
   organization row `FOR NO KEY UPDATE`, which serializes concurrent owner
   changes, and raises `restrict_violation` when the organization would keep
   members but no owner. It is `SECURITY DEFINER` because `scheduler_user` deletes
   users with no privilege on `members`, and the check has to run for that cascade
   too. Deferred, so a handover inside one transaction is judged on its final
   state.
2. **The trigger protects other members, not a lone member from themselves.** An
   organization whose only member changes role or leaves is not refused. No
   request path reaches that state (Better Auth refuses the last owner stepping
   down), and it strands nobody else.
3. **Account deletion is refused before anything is deleted.** `hooks.before`
   answers `409 organization_owner_required` on `POST /api/auth/delete-user`
   while the account is the only owner of an organization with other members,
   so no confirmation email goes out. At the moment of deletion
   `user.deleteUser.beforeDelete` removes the account's memberships in one
   statement and lets the trigger judge it; a refusal is the same `409`, and
   Better Auth has deleted no session or credential yet.
4. **`hooks.before` resolves the session the way the endpoint will.** A request
   that carries an `Authorization` header is resolved by dispatching `get-session`
   through the plugin pipeline, so the bearer plugin's own conversion decides
   which session is checked.
5. **`/api/auth/list-sessions` is disabled.** It returns the raw token of every
   session of the caller, and the bearer plugin accepts a raw token as a
   credential. `GET /api/v1/sessions` lists sessions without tokens.
6. **The inactive-user purge is keyed on `users.statusChangedAt`**, stamped by
   the `users_status_changed` trigger, not on `updatedAt`. Only Prisma Client
   maintains `updatedAt`, so a status set through SQL kept the row's old
   timestamp and the account was erased the same night.

## Consequences

- The only owner has to hand ownership over, or remove the other members, before
  deleting their account. A confirmation link that was issued earlier and is
  refused at the callback is consumed; a new one has to be requested.
- When the last member of an organization goes, its pending invitations are
  deleted with them, so nobody can join an organization that has no owner left.
- The purge skips an inactive account that is still the only owner of an
  organization with other members and logs how many it kept. Such an account
  stays until an operator transfers ownership.
- Test fixtures may still demote the single member of a personal organization.
  A fixture that leaves **other** members without an owner is refused.
- A race that reaches the trigger from a Better Auth route surfaces as a generic
  `500`, because the route has no mapping for it. The application-level checks in
  front of it make that the exception.
- A deployed fork needs an additive migration: the `statusChangedAt` column
  (backfilled from `updatedAt` for accounts that are not `ACTIVE`), the
  `users_status_statusChangedAt_idx` index, and both triggers.

## Not changed, by product decision

- **Role assignment is not capped by the assigner's own permissions.** Any member
  holding `member:update` can assign every role except `owner`, including to
  themselves. Treat `member:update` as member administration when composing a
  custom role.
- **A pending invitation stays valid after its inviter is removed or demoted**,
  until it expires or is cancelled.

## Alternatives rejected

- **Application-level owner checks only.** Better Auth writes outside any
  transaction this code controls, so a check in a hook cannot be made atomic with
  the write it guards. The same reasoning put `members_role_defined` in the
  database.
- **Requiring an owner in every organization that has members.** Stricter, and it
  would also refuse the single-member case — which nothing reaches through the
  API and which every permission test relies on to demote its own caller.
- **Re-implementing the bearer conversion in the hook.** It would have to track
  the plugin's parsing and signing rules across upgrades; dispatching
  `get-session` asks the plugin itself.
- **Deleting sessions when an account stops being `ACTIVE`.** With the session
  row gone the authoritative read finds nothing to check, and a cached cookie
  would then authenticate Better Auth routes for up to the cookie-cache lifetime.
  Checking the status on every request has no such window.
- **Requiring signed bearer tokens** (`bearer({ requireSignature: true })`). It
  would also neutralise a leaked raw token, but it breaks any client that sends
  the `token` field of the sign-in response, and no such client can be ruled out
  from this repository. Left as a deployment decision.
