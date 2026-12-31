# redis

BullMQ queues, dead-letter queues and the leader lease, on the **queue** Redis (`REDIS_QUEUE_*`). The **cache**
Redis (`REDIS_CACHE_*`) is a separate instance, so its load does not disturb the jobs. `apps/api` connects to it
directly for rate limits, idempotency, health and the Socket.io adapter.

**Tag**: `scope:infra`.

| Export                     | Purpose                                                                  |
| -------------------------- | ------------------------------------------------------------------------ |
| `RedisQueueModule`         | The BullMQ connection. Declare a queue with `BullModule.registerQueue()` |
| `RedisQueueCommandsModule` | Adds `REDIS_QUEUE_CLIENT`, an ioredis client. Do not open a second one   |
| `QueueConsumers`           | Starts the processors and the queue listeners after the bootstrap        |
| `QueueProcessor`           | Base class of a processor. It declares the validated `concurrency`       |
| `enqueueUnlessPending`     | Adds a job with a fixed id, or runs it again                             |
| `DeadLetterModule`         | Copies failed jobs of a queue to its dead-letter queue                   |
| `DeadLetterMonitorModule`  | Adds failed jobs that no router saw. The scheduler runs it               |
| `RedisLeaderLease`         | Leader election                                                          |

Queue names come from `QUEUE_NAMES` in `@nestjs-fastify-nx/shared`.

## Start the consumers

No processor and no `@QueueEventsListener` starts by itself. The `AppModule` class of an app that has one calls
`QueueConsumers.start(reportFailure)` in `onApplicationBootstrap`, when all command handlers exist. `reportFailure`
receives each job that failed for good one time. [Why](../../../../docs/contributor-gotchas.md#queues-scheduler-and-metrics).

## Run a job again under the same id

BullMQ ignores a job whose `jobId` exists, also when that job failed. `enqueueUnlessPending()` keeps a pending job
and runs a finished job again, with the new data and all its attempts, if `rerunAfter` contains its state:

```ts
await enqueueUnlessPending(queue, {
  name: BULL_JOB_NAMES.VERIFY_MAGIC_BYTES,
  data: request,
  options: { ...RETRIED_JOB_OPTIONS, jobId: verificationJobId(request.key) },
  rerunAfter: ['completed', 'failed'],
});
```

Two concurrent calls do not add two jobs, but they can cause one more run. The processor must be idempotent.

## Dead-letter queues

Each business queue has a dead-letter queue. The worker imports it:

```ts
DeadLetterModule.forFeature(QUEUE_NAMES.EMAIL_NOTIFICATION);
```

- `dlqNameFor(queue)` adds `.dlq`. BullMQ reserves `:`, so the separator is a dot.
- `DeadLetterEnvelope` holds the payload, the failure reason, the number of attempts and the time. Secret email
  bodies are redacted.
- A dead-letter queue never deletes a job. Inspect it in Bull Board (`/api/admin/queues`).
