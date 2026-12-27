# messaging

The event bus and the transactional outbox. For its purpose and its limits, read
[What the outbox is for](../../../../docs/code-standards.md#what-the-outbox-is-for).

**Tag**: `scope:infra`.

| Export                    | Purpose                                                                              |
| ------------------------- | ------------------------------------------------------------------------------------ |
| `MessagingModule`         | The event bus and the publisher                                                      |
| `OutboxPublisher`         | The adapter of `EVENT_PUBLISHER_PORT`                                                |
| `EventBusService`         | Delivers an event to the `@OnEvent` listeners, in the scope of its organization      |
| `OutboxRelayModule`       | The relay. Only the scheduler imports it                                             |
| `OUTBOX_RELAY_LEADERSHIP` | Token that decides if this replica can relay. The scheduler binds its leader service |
| `OutboxRetentionService`  | Deletes old rows                                                                     |

## Publish

A handler injects `EVENT_PUBLISHER_PORT` from `@nestjs-fastify-nx/core` and publishes inside `transaction()` of
`TRANSACTION_PORT`. The event row then commits with the state change. Outside a transaction, `OutboxPublisher`
throws. Triggers write the events of the tables that Better Auth writes.

## Relay

`OutboxRelayService` reads the rows with an empty `processedAt`, awaits the listeners and sets `processedAt`. After
a failure it tries again with a backoff, up to `OUTBOX_MAX_ATTEMPTS` (10), then parks the row. A permanent
`DomainException` parks it immediately. For the variables, read
[Eventing & Outbox](../../../../docs/environment.md#eventing--outbox).
