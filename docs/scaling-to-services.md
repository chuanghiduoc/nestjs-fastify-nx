# Scaling to services

How to split this codebase into services, and why it is not split today.

## Where the repo already stands

| Property              | State                                                                                                                          |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Deployable units      | `api`, `worker` and `scheduler` from one `app` image; `migration` from its own image                                           |
| Bounded contexts      | 9: `users`, `audit-log`, `upload`, `organizations`, `api-keys`, `notifications`, `feature-flags`, `terms`, `sessions`          |
| Cross-context imports | Blocked by lint. A declared edge can import the `contract` of another context                                                  |
| Table ownership       | Enforced by lint. Only the owner writes a table                                                                                |
| Events                | Rows of `outbox_events`, delivered at least once. Names in `DOMAIN_EVENTS`; payload schemas in the `contract` of the publisher |
| Foreign keys          | Only to `users` and `organizations`, never between two feature contexts                                                        |

`stored_files` and `audit_logs` have no foreign key. A file and an audit entry stay after their user is gone, and the scheduler can delete the objects of an organization after it is gone.

## Table ownership

`tools/generators/src/eslint-rules/table-ownership.map.mjs` is the source of truth. Each Prisma model has one owner: a context, or an infra folder (`infra/messaging` for `outbox_events`; `infra/auth` for accounts, verifications and two-factor secrets). `TABLE_GRANTS` declares each read of a table of another owner:

| Accessor                | Table                                                   | Reason                                    |
| ----------------------- | ------------------------------------------------------- | ----------------------------------------- |
| `modules/organizations` | `users`                                                 | Member list, and the status of an inviter |
| `modules/upload`        | `organizations`                                         | Finds files of a deleted organization     |
| `infra/auth`            | `users`, `sessions`, `members`, `teams`, `team_members` | Resolves the caller of each request       |
| `infra/authorization`   | `members`, `organization_roles`                         | Resolves permissions                      |
| `apps/api`              | `outbox_events`                                         | Outbox metrics                            |

The scheduler has no grant. It dispatches to the owner of the data:

| Data                           | Owner                   | Entry point                                                                                                                                                    |
| ------------------------------ | ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `users`                        | `modules/users`         | `PurgeInactiveUsersCommand`                                                                                                                                    |
| `sessions`                     | `modules/sessions`      | `PurgeExpiredSessionsCommand`                                                                                                                                  |
| `invitations`, `organizations` | `modules/organizations` | `PurgeExpiredInvitationsCommand`, `ScheduleMemberlessDeletionsCommand`, `PurgeScheduledOrganizationsCommand`                                                   |
| `notifications`                | `modules/notifications` | `PurgeReadNotificationsCommand`                                                                                                                                |
| `audit_logs` partitions        | `modules/audit-log`     | `EnsureAuditLogPartitionsCommand`, `PurgeAuditLogPartitionsCommand`                                                                                            |
| `stored_files` and the objects | `modules/upload`        | `ReclaimStaleUploadsCommand`, `ExpireStagedUploadsCommand`, `ReclaimOrphanedUploadsCommand`, `PurgeDeletedUploadsCommand`, `RecoverUploadVerificationsCommand` |
| `verifications`                | `infra/auth`            | `VerificationRetentionService`                                                                                                                                 |
| `outbox_events`                | `infra/messaging`       | `OutboxRetentionService`                                                                                                                                       |

A split must replace each of these reads with an event or an API call. It must also replace two kinds of access that lint cannot see:

- SQL triggers in `prisma/migrations`. For example, `members_owner_retained` revokes rows of `api_keys`, and `api_keys_issuer_is_member` reads `members`.
- The writes of Better Auth to `users`, `sessions` and the organization tables.

## What is deliberately not done yet

A split costs network failures, eventual consistency and a pipeline per service. Split only when one of these is true:

- a context must scale on a different axis
- teams block each other on release
- a context needs its own SLA or deploy cadence
- compliance requires isolated data

## Stage 1 — separate runtime, shared database

This stage is reversible and needs no change of application code. It gives independent deploys and scaling, but no data isolation.

1. Run `pnpm gen:app <name>`.
2. Set `tags: ["scope:<name>"]` in its `project.json`, and add the scope to `eslint.config.mjs`.
3. Add a service to `docker/compose.*.yml` on the app image, with the command `node dist/apps/<name>/main.js`.

## Stage 2 — separate data for an edge context

The candidates are `audit-log` and `upload`, because no foreign key points at their tables, and `notifications`, which only reacts to events. Do not move `api-keys`: every machine request would need a network call.

1. Move the tables to their own database, and give the service its own `DATABASE_URL`.
2. Treat `userId` as a value, not as a foreign key.
3. Replace the `@OnEvent` subscription with a broker subscription: add one adapter behind `EventPublisherPort`. To select the broker, read [BullMQ, RabbitMQ or Kafka](./code-standards.md#bullmq-rabbitmq-or-kafka).
4. Keep the consumers idempotent: the outbox can deliver an event more than once.

`DOMAIN_EVENTS` and the payload schemas are the wire contract. `OUTBOX_SCHEMA_VERSION` versions only the envelope, and the relay does not check the payload. Change a payload schema only by adding optional fields.

## Stage 3 — separate the core (users/auth)

Do this last. Better Auth writes `users`, `sessions`, `accounts` and `verifications` outside the Nest pipeline, and the triggers of the `users.*` events are on those tables. After the split:

- every other service gets a `userId` and verifies sessions against the identity service
- no transaction spans two contexts: compensate with sagas on the outbox
- the interaction between `users.logged_out` and the delete cascade of a user (read the trigger SQL) must be designed again. Correctness usually breaks here first

## Checklist for extracting one context

- [ ] The context owns its tables, and no grant in `table-ownership.map.mjs` points at them
- [ ] Each inbound dependency is an event or an API call
- [ ] Its events are in `DOMAIN_EVENTS`, with a payload schema in its `contract`
- [ ] Its consumers are idempotent and parse payloads with `safeParse`
- [ ] `/health/ready` checks only the dependencies that serve requests
- [ ] The new `scope:*` tag is in `eslint.config.mjs`, and lint passes
- [ ] The production image boots ([smoke test](deployment.md#building-images)). A dependency missing from the pruned `package.json` shows here first
