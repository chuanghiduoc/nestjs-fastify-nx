# Observability

Logs, traces and metrics. One id connects them.

## The correlation id

- **`X-Request-Id`** (response header, and `requestId` in an error body) is the OpenTelemetry trace id. Search
  for the same value in the logs and in Jaeger. Without a trace, it is a random 128-bit hex value.
- **`X-Correlation-Id`** connects several requests of one client. The client can send it. The default is the
  request id.

The api ignores an `X-Request-Id` from the client unless `TRUST_INBOUND_REQUEST_ID=true`. Set it only behind a
trusted gateway. `sanitizeClientId` accepts only `[A-Za-z0-9._~-]{1,128}` and drops other values, which prevents
log injection.

## Structured logging (pino)

The configuration is `libs/infra/src/observability/lib/pino-logger-config.ts`. Production writes JSON.
Development uses `pino-pretty`. `LOG_LEVEL` sets the threshold (default `info`).

- **Each line** has `service`, `env`, `pid` and `hostname`. With tracing on, it also has `trace_id` and `span_id`.
- **Each line of a request**, also from a handler, a repository or a listener, has `requestId`, `correlationId`,
  `userId` and `organizationId`. This works without tracing.
- **Slow queries:** a `warn` with the query template and the duration, never the parameters, when a query takes
  longer than `DATABASE_SLOW_QUERY_MS` (200 ms).
- **Probes:** the access log skips `/metrics` and `/api/v1/health*`.
- **Redaction is a deny-list:** `SENSITIVE_REDACT_PATHS` in `libs/shared/src/lib/logger-redact.ts`. A new secret
  field appears in clear until you add its key there.

## Distributed tracing (OpenTelemetry)

`OTEL_ENABLED=true` starts the SDK (`libs/infra/src/observability/lib/start-tracing.ts`). Each `main.ts` must
import it first, before `http`, `pg` and `ioredis` load.

- **Automatic spans:** HTTP, PostgreSQL, ioredis, GraphQL and socket.io.
- **Use-case spans:** the command and query buses make a `command.<Name>` or `query.<Name>` span for each
  dispatch. It shows which handler is slow.
- **Inbound context:** the api ignores an inbound `traceparent` and `baggage`. Set
  `OTEL_TRUST_INBOUND_TRACEPARENT=true` only behind a trusted mesh that owns the root span.
- **Sampling:** `OTEL_TRACES_SAMPLER_RATIO` (default `1`) applies to new root traces. A child follows its parent.
  Keep `1` when the collector uses tail sampling: it cannot recover a trace that the app dropped.

The collector (`docker/otel-collector/config.yaml`) keeps each error, each trace over 1 s and 5% of the others.
Tail sampling needs all spans of a trace in the same collector.

## Metrics (Prometheus)

Prometheus reads `/metrics` of the api. `ENABLE_METRICS=true` turns it on, and `METRICS_ALLOW_CIDRS` lists the
scrapers ([Runbook](./runbook.md#6-metrics-endpoint-unreachable-or-leaking)). The worker and the scheduler have
no endpoint: set `OTEL_METRICS_EXPORT_ENABLED=true` there to push OTLP metrics. Keep it `false` in the api, or
the series count twice.

| Series                                                               | Meaning                                                | Written by   |
| -------------------------------------------------------------------- | ------------------------------------------------------ | ------------ |
| `http_requests_total`, `http_request_duration_seconds`               | Labels: method, route template, `status_code`          | Each replica |
| `cqrs_commands_total`, `cqrs_queries_total`, `cqrs_duration_seconds` | Rate, errors and duration of each use case             | Each replica |
| `bullmq_job_duration_seconds`                                        | Duration of the jobs                                   | Each replica |
| `bullmq_jobs_total`                                                  | Jobs by queue and status                               | The leader   |
| `bullmq_queue_depth`                                                 | Jobs by queue and state                                | The leader   |
| `bullmq_oldest_waiting_job_age_seconds`                              | Age of the oldest job that no worker took              | The leader   |
| `bullmq_dlq_depth`                                                   | Waiting and failed jobs of each dead-letter queue      | The leader   |
| `outbox_lag_seconds`                                                 | Age of the oldest outbox event inside its retry budget | The leader   |
| `outbox_parked_events`                                               | Undelivered outbox events without retry budget         | The leader   |

**Never use `requestId`, `userId` or a raw path as a label.** Each value makes a new series.

The alert rules are in `docker/prometheus/alert_rules.yml`. The [Runbook](./runbook.md) tells what to do for each
of them.

### Global-state metrics

A metric that describes shared Redis or PostgreSQL state has one writer: `MetricsLeaderService` elects one api
replica. If each replica wrote it, the counters would grow with the number of replicas. Aggregate normally:

- Counter: `sum by (queue, status) (rate(bullmq_jobs_total[5m]))`
- Gauge: `max by (queue, state) (bullmq_queue_depth)`

## Health

| Endpoint                          | Use                   | Checks                                      |
| --------------------------------- | --------------------- | ------------------------------------------- |
| `GET /api/v1/health/live`         | Liveness probe        | The process only                            |
| `GET /api/v1/health/ready`        | Readiness probe       | PostgreSQL primary and both Redis instances |
| `GET /api/v1/health/dependencies` | Dashboards and alerts | BullMQ, pgbouncer and replication lag       |
| `GET /api/v1/health`              | Full check            | The readiness checks and the heap           |

**Do not add a deep check to `/health/ready`, and do not use `/health/dependencies` as a probe.** All replicas share
these dependencies, so one short fault would remove every pod at the same time. Set a `failureThreshold` of
about 3 on the readiness probe.

`/health/dependencies` accepts only the addresses in `METRICS_ALLOW_CIDRS`.

## Privacy & retention

- **Personal data in logs:** `userId` and `remoteAddress`. Never log an email or a name.
- **Retention:** set it in the backend, because the app does not. For example: logs 14–30 days, traces 7 days,
  metrics 15 months.
- **A trace has no query string**, because it can hold a signed link or an OAuth code. If you add an HTTP client
  with its own instrumentation, give it the `recordSafeRequestUrl` hook. The `*-egress.spec.ts` files check the
  data that leaves the process.

## Resilience

- **Load shedding:** the api answers `503` with `Retry-After` when the event loop stalls longer than
  `HTTP_MAX_EVENT_LOOP_DELAY_MS` (1 s). The liveness probe is exempt.
- **Compression:** gzip for responses over 1 KB.
- **Rate limiting:** see [Environment](./environment.md#rate-limiting--request-body-limits).

## Sentry and OpenTelemetry

Set `SENTRY_TRACES_SAMPLE_RATE=0` when `OTEL_ENABLED=true`. If both trace, they make unrelated trace ids, and the
app shows a warning at startup. Find the Sentry error of an api request through its `requestId` tag.

- **Better Auth** answers its own failures without a throw. `logBetterAuth` sends a report to Sentry only at error
  level, with an `Error` object, and when the client did not cause it. All other reports stay in the log.
- **A job that failed for good** makes one event, with the tags `queue`, `jobName` and `jobId`. "For good" means:
  no attempt is left, `UnrecoverableError`, or stalled past the limit. A failure that BullMQ will retry makes no
  event. The replica that ran the last attempt sends it, so more replicas do not add events.
- **A cron run that throws** makes one event with the tag `cron`, the label of the job. The next tick runs as usual.
- **The worker and the scheduler set `reportsRepeatedErrors`.** By default, Sentry drops an error that equals the one
  before it, whatever its tags. A cron job that fails each night in the same way would then make one event, and only
  the first job of a mail outage would be visible. In an outage, expect one event for each failed job.
- **Job data is never in an event**, because an email job holds an address and a secret link. The error text is
  sent, and `beforeSend` in `start-sentry.ts` removes addresses and values such as `token=…` from it. It does not
  recognize a secret in the path of a link, so never put job data in an error message.
- **Do not load Sentry before the other imports to get these reports.** The SDK would then wrap each `@Processor`
  and report every retry, and the result would depend on the module order in the webpack bundle. `startSentry()`
  stays after the imports, and `QueueConsumers` and `LeaderJobRunner` send the reports.
- **A request that the watchdog answered with `503`** makes one event. If its handler finishes later, it makes only
  a warning. If the handler fails later, Sentry gets that error too.

## How-to: enable, explore, extend

### Enable the local stack

```bash
./scripts/build-dev.sh --with-obs
```

This adds `docker/compose.observability.yml`: the collector, Jaeger, Prometheus, Loki, Alloy and Grafana. It turns
on tracing and metrics, so `.env` needs no change. If Docker uses a bridge outside `172.16.0.0/12`, set
`METRICS_ALLOW_CIDRS`.

| UI         | URL                    | Content                                                  |
| ---------- | ---------------------- | -------------------------------------------------------- |
| Jaeger     | http://localhost:16686 | Traces                                                   |
| Prometheus | http://localhost:9090  | Metrics, and the rules under `/alerts`                   |
| Grafana    | http://localhost:3001  | Dashboards and logs (`admin` / `GRAFANA_ADMIN_PASSWORD`) |

The collector receives OTLP on `localhost:4317` (gRPC) and `localhost:4318` (HTTP).

The overlay is for local use: Jaeger, Prometheus and Loki have no authentication, and Alloy mounts the Docker
socket. Do not publish the ports. On a remote host, use an
[SSH tunnel](./deployment.md#viewing-logs--errors-on-a-headless-server).

### Explore

- **From a log to its trace:** search for the `trace_id` in Jaeger.
- **From a service to a span:** select `nestjs-fastify-api`, `-worker` or `-scheduler` in Jaeger.
- **Dashboards:** API Overview and Queue Health.

### Add a metric

Declare the series in `apps/api/src/common/metrics/metrics.service.ts`, then record it where the work happens:

```ts
readonly widgetsBuilt = new Counter({
  name: 'widgets_built_total',
  help: 'Widgets built by outcome',
  labelNames: ['outcome'] as const,
  registers: [this.registry],
});

this.metrics.widgetsBuilt.inc({ outcome: 'ok' });
```

For a [global-state metric](#global-state-metrics), start the collector method with
`if (!this.leader.isLeader()) return;` (see `queue-depth.collector.ts`). For a gauge, also register
`leader.onLeadershipLost(() => gauge.reset())`: without it, the old leader exports its last value forever. Do not
write a second lease: use `RedisLeaderLease` from `@nestjs-fastify-nx/infra/redis`.

### Add a trace span

Do not add a span for HTTP, the database, Redis or a command: they have one. For other work:

```ts
import { trace } from '@opentelemetry/api';

await trace.getTracer('my-context').startActiveSpan('rebuild-index', async (span) => {
  try {
    await doWork();
  } catch (err) {
    span.recordException(err as Error);
    throw err;
  } finally {
    span.end();
  }
});
```

### Add a structured log field

Add the field to `RequestContextStore`, set it in `logging.module.ts`, and add it to `requestContextMixin` in
`pino-logger-config.ts`. Pass a value from the client through `sanitizeClientId` first.

### Add an alert rule

Edit `docker/prometheus/alert_rules.yml`, validate it, then reload Prometheus:

```bash
docker run --rm --entrypoint promtool \
  -v "$(pwd)/docker/prometheus/alert_rules.yml:/rules.yml:ro" \
  prom/prometheus:v3.17.0 check rules /rules.yml
curl -X POST http://localhost:9090/-/reload
```

No Alertmanager is configured, so an alert reaches nobody. Before production:

1. Add an Alertmanager under `alerting:` in `docker/prometheus/prometheus.yml`, with a route to your team.
2. Set `SENTRY_DSN` on the worker and the scheduler, not only on the api, and add an alert rule in Sentry. Without
   it, a failed job or cron run is only in the log, and a failed job also in its dead-letter queue.

### Add / edit a Grafana dashboard

Edit it in Grafana, export the JSON (Share → Export → Save to file), and commit it to
`docker/grafana/provisioning/dashboards/`. Grafana does not save a change to a provisioned dashboard.

### Verify a change end-to-end

```bash
curl -s localhost:3000/metrics | grep -E 'http_requests_total|route='
curl -s 'http://localhost:16686/api/traces?service=nestjs-fastify-api&limit=1' | grep traceID
docker exec <project>-redis-queue-1 sh -c \
  'REDISCLI_AUTH=$REDIS_QUEUE_PASSWORD redis-cli -p 6380 GET bull:metrics:collector-leader'
curl -s http://localhost:9090/api/v1/rules | grep -o '"health":"[a-z]*"'
```
