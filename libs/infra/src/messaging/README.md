# messaging

Internal event bus and transactional outbox — the seam between domain events
and durable side-effects (BullMQ jobs, integration events).

**Tag**: `scope:infra`.

## Public API

```ts
import {
  MessagingModule,
  EventBusService,
  OutboxPublisher,
  OutboxRelayModule,
  OutboxRetentionService,
  OUTBOX_RELAY_LEADERSHIP,
  type OutboxRelayLeadership,
} from '@nestjs-fastify-nx/infra/messaging';
```

The package keeps `OutboxRelayService` and `OUTBOX_SCHEMA_VERSION` internal. The version stamps every
serialized payload, so a relay can tell which shape it is reading. `OutboxRetentionService` deletes old
rows. `OUTBOX_RELAY_LEADERSHIP` is the token `OutboxRelayModule` resolves to decide whether this
replica may drain the outbox — the scheduler binds its `SchedulerLeaderService` to it, which is why
only one replica relays at a time.

## Two drivers, one port

Domain code publishes through the `EVENT_PUBLISHER_PORT` token (defined in
`@nestjs-fastify-nx/core`). The implementation behind it is selected at
bootstrap by `EVENT_PUBLISHER_DRIVER` (default `outbox`):

| Driver      | Implementation    | Durability                     | Use when                    |
| ----------- | ----------------- | ------------------------------ | --------------------------- |
| `inprocess` | `EventBusService` | None (in-memory EventEmitter2) | Local development and tests |
| `outbox`    | `OutboxPublisher` | Postgres `outbox_events` table | Production                  |

Switching drivers changes where the event is delivered. For atomic aggregate + event commits, call
the publisher from `PrismaService.transaction(...)`; its async transaction context automatically
routes the outbox write through the same Prisma client. Database triggers remain appropriate for
writers such as Better Auth that own their transaction outside the application service.

## Outbox flow

```
Prisma transaction / database trigger
  ├── insert/update domain row
  └── insert outbox_events row (same tx, atomic)

OutboxRelayService (in scheduler app)
  ├── poll outbox_events WHERE processedAt IS NULL
  ├── dispatch to @OnEvent listeners (which write a row of their context or enqueue a BullMQ job)
  ├── mark processedAt = now()
  └── on failure: increment attempts, retry up to OUTBOX_MAX_ATTEMPTS, then park
```

Tunables (see `docs/environment.md`):

| Variable                      | Default | Purpose                      |
| ----------------------------- | ------- | ---------------------------- |
| `OUTBOX_POLL_INTERVAL_MS`     | `1000`  | Relay polling cadence        |
| `OUTBOX_BATCH_SIZE`           | `50`    | Max events claimed per batch |
| `OUTBOX_MAX_BATCHES_PER_TICK` | `20`    | Max batches claimed per poll |
| `OUTBOX_MAX_ATTEMPTS`         | `10`    | Retry budget before parking  |

## Why the outbox?

A naive `EventEmitter` publish after `prisma.transaction` introduces a
window where the DB commit succeeds but the publish fails (process crashes,
Redis is down, listener throws). The outbox closes that window, because the event row is written
by the same transaction as the aggregate change: either both are durable or neither is.
`OutboxPublisher` throws outside `PrismaService.transaction(...)`.

The outbox is not a queue. For the difference, and for the choice between BullMQ, RabbitMQ and
Kafka, read [What the outbox is for](../../../../docs/code-standards.md#what-the-outbox-is-for).
