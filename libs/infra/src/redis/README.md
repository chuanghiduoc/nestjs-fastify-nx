# redis

Redis modules for the queue tier — two separate Redis instances on different
ports so cache/rate-limit traffic never disrupts queued jobs. This lib owns the
BullMQ queue + dead-letter wiring; the cache instance (`REDIS_CACHE_HOST` /
`REDIS_CACHE_PORT`) is consumed directly by rate-limit, idempotency, the
Socket.io pub/sub adapter, and the health probe — not through a module here.

**Tag**: `scope:infra`.

## Public API

```ts
import {
  RedisQueueModule,
  REDIS_QUEUE_CLIENT,
  enqueueUnlessPending,
  DeadLetterModule,
  dlqNameFor,
  createDeadLetterRouterClass,
  routeFailedJobToDlq,
  type DeadLetterEnvelope,
} from '@nestjs-fastify-nx/infra/redis';
```

`REDIS_QUEUE_CLIENT` resolves to the ioredis client already connected to the queue instance. Inject
it (`@Inject(REDIS_QUEUE_CLIENT) redis: Redis`) rather than opening a second connection for things
like a processor's SETNX idempotency guard.

## Queue

`RedisQueueModule` configures the BullMQ connection against the queue
instance (`REDIS_QUEUE_HOST` / `REDIS_QUEUE_PORT`) with prefix
`REDIS_QUEUE_PREFIX` (`bull` by default). Feature modules declare queues with
`@nestjs/bullmq`'s `BullModule.registerQueue(...)`.

Queue names live in `@nestjs-fastify-nx/shared` (`QUEUE_NAMES`) so producers
and consumers can't drift.

## Run a job again under the same id

`enqueueUnlessPending()` adds a job with a fixed `jobId`, and does nothing while that job is pending.
`rerunAfter` lists the finished states after which the job runs again, with the new data and all its
attempts. Two concurrent calls do not add two jobs. If the job finishes again before the slower call
restarts it, that call starts one more run. Thus the processor must be idempotent.

```ts
await enqueueUnlessPending(queue, {
  name: BULL_JOB_NAMES.VERIFY_MAGIC_BYTES,
  data: request,
  options: { ...RETRIED_JOB_OPTIONS, jobId: verificationJobId(request.key) },
  rerunAfter: ['completed', 'failed'],
});
```

## Dead-letter queues

For at-least-once durability, every business queue gets a paired DLQ. The
naming convention is enforced by `dlqNameFor(queueName)`, which appends `.dlq`.
The separator is a dot, not a colon — BullMQ reserves `:` for its internal Redis
key scheme and rejects it in custom ids.

`createDeadLetterRouterClass(queue)` returns a `QueueEventsHost` subclass already
decorated with `@QueueEventsListener(queue)` — it listens for failures, it is not
a `@Processor`. Register it as a provider:

```ts
@Injectable()
class EmailDeadLetterRouter extends createDeadLetterRouterClass(QUEUE_NAMES.EMAIL_NOTIFICATION) {
  // Jobs that land in the failed set are auto-routed to email-notification.dlq
}
```

The `DeadLetterEnvelope` type captures the original payload, error, and
attempt history — inspect a DLQ via Bull Board (`/api/admin/queues`).

## Pub/sub for Socket.io

The Socket.io adapter (`@socket.io/redis-adapter`) uses `REDIS_PUBSUB_DB` (DB
index 2 by default on the cache instance) for cross-pod broadcast. That
configuration is wired in `apps/api`, not here — this lib only owns the
client connections.
