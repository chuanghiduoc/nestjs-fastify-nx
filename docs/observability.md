# Observability

How the API emits logs, traces and metrics, and how they correlate. Three signals, one id.

The first part of this page describes the design and the reasons for it. The second part,
[How-to: enable, explore, extend](#how-to-enable-explore-extend), gives the procedures.

## The correlation id

Every request is identified by one id shared across all three signals and the HTTP boundary:

- **`X-Request-Id`** (response header + `requestId` in error bodies) defaults to the active
  **OpenTelemetry trace id** (W3C 128-bit hex). So the value in a client's response header is
  the same id you search for in the trace backend and in the logs — no mapping table. It is a
  **search key only** — it never controls the trace context (that is owned by OTel; see tracing).
- Precedence: trusted-gateway `X-Request-Id` (only with `TRUST_INBOUND_REQUEST_ID=true`) → active
  `trace_id` → random 128-bit hex (`generateCorrelationId()`, when no valid trace id is available). Set in
  `CorrelationIdMiddleware` / the CLS setup and mirrored by `fastify-error-handler` for
  Fastify-level failures.
- **Client ids are sanitized at the boundary** (`sanitizeClientId`, `request-id.ts`): only
  `[A-Za-z0-9._~-]{1,128}` is accepted. Anything with a newline/control char (log-injection
  vector) or over the length cap (log/trace-storage bloat) is discarded and a fresh id is minted —
  the raw client value never reaches a log line or span attribute. A public caller cannot select
  the per-request support id even if its value is syntactically valid.
- **`X-Correlation-Id`** spans a client journey (multiple requests). Same sanitization; defaults to
  the request id when the client omits it. A client that wants to tie several calls together sends
  its own stable value.

> UUIDv7 (`generateId()`) is used for **database primary keys** — its time ordering keeps
> B-tree indexes compact. It is deliberately **not** used for correlation ids, where matching
> the trace-id hex shape matters more than sortability.

## Structured logging (pino)

`nestjs-pino` + `pino-http`, configured in `libs/infra/src/observability/lib/pino-logger-config.ts`.

- **Dev**: `pino-pretty`, colourised, single-line, numeric level.
- **Prod**: raw JSON with the level as a string label (`"level":"info"`) — what Loki / ELK /
  Datadog / GCP index on.
- **Every line carries** `service`, `env`, `pid`, `hostname` (base fields), `trace_id` /
  `span_id` (injected by the OTel pino instrumentation, when tracing is on), and — via an
  **AsyncLocalStorage request context** (`nestjs-cls`) surfaced by a pino `mixin` — top-level
  `requestId`, `correlationId`, and `userId` on **every log line emitted within an active
  request context** (not just the HTTP access log). A command handler, repository, or event
  listener logs with the same request context **even when `OTEL_ENABLED=false`**. Startup and
  background (non-request) logs simply omit these fields — the mixin is a no-op with no store. The mixin is a no-op in apps that never seed the store
  (worker/scheduler) and is additive to — never clobbers — the OTel trace fields. Pivot from
  any log line to its trace by `trace_id`, or to its request by `requestId`.
- **Slow-query log** — `PrismaService` emits a `warn` (query template + duration only, **never**
  bound params) when a query exceeds `DATABASE_SLOW_QUERY_MS` (default 200 ms), giving DB-latency
  visibility that works even with tracing disabled.
- **Compact serializers**: requests log `{ method, url, remoteAddress }` and responses
  `{ statusCode }` — not the full header/body dump. Smaller lines, smaller PII surface;
  `responseTime` is still emitted at top level.
- **Probe noise dropped**: `autoLogging.ignore` skips `/metrics` and `/api/v1/health*` so
  Kubernetes/Prometheus polling doesn't bury real traffic (the trace still records them).
- **Redaction**: `SENSITIVE_REDACT_PATHS` (`libs/shared/src/lib/logger-redact.ts`) censors auth
  headers, cookies, and any `*.password` / `*.token` / `*.sessionToken` / `*.secret` key.
- `LOG_LEVEL` sets the threshold (default `info`).

## Distributed tracing (OpenTelemetry)

`libs/infra/src/observability/lib/start-tracing.ts`, imported first in each app's `main.ts` so the SDK
patches `http`/`pg`/`ioredis` before they load. Enabled by `OTEL_ENABLED=true`.

- **Resource**: `service.name`, `service.namespace`, `service.version`, `deployment.environment`.
- **Exporters**: OTLP/HTTP for traces (`OTEL_EXPORTER_OTLP_ENDPOINT`). OTLP **metric** push is
  opt-in via `OTEL_METRICS_EXPORT_ENABLED` (see Metrics — off in the API, on in worker/scheduler).
- **Sampling**: `ParentBasedSampler(root = TraceIdRatioBasedSampler(OTEL_TRACES_SAMPLER_RATIO))`.
  ParentBased is deliberate: the ratio only decides for a **new** root trace; a child span always
  **honors the parent's sampled flag**, so cross-service traces don't come back with holes (a bare
  ratio sampler lets a downstream service drop spans its parent kept). Default ratio `1`.
- **Inbound trace context is not trusted by default** (`OTEL_TRUST_INBOUND_TRACEPARENT=false`).
  On a public edge the propagator still **injects** our context downstream but **ignores** any
  inbound `traceparent`/`baggage`, so external callers can't inject or collide trace ids, force the
  sampling decision, or smuggle baggage. Set `true` only behind a trusted mesh/gateway that owns the
  root span; then the ParentBased sampler honors the upstream decision as intended.
- **Auto-instrumentation**: HTTP, Postgres, ioredis, GraphQL, socket.io, pino (log injection).
  `fs` is disabled.
- **CQRS use-case spans** — auto-instrumentation stops at the framework boundary (HTTP/DB/redis),
  so a traced `CommandBus`/`QueryBus` (`libs/core`) wraps every dispatch in a `command.<Name>` /
  `query.<Name>` span. This is where a slow request is attributed to a **specific handler**
  instead of "the whole HTTP call". Records exceptions + `ERROR` status on failure. Deliberately
  **not** added to HTTP/DB/redis (already auto-instrumented — would double-span); a cheap no-op
  when tracing is off (the OTel API's default no-op tracer).
- Graceful shutdown on `SIGTERM`/`SIGINT`.

### Sampling strategy per environment

Head sampling (the ratio above) decides **before** a request is known to be slow or failing. A tail
sampler cannot recover a trace already discarded by the application. When using the bundled
Collector tail sampler, send every trace to it (`OTEL_TRACES_SAMPLER_RATIO=1`) and let the collector
keep errors/slow traces plus a baseline sample:

| Env         | `OTEL_TRACES_SAMPLER_RATIO` | Collector tail sampling     |
| ----------- | --------------------------- | --------------------------- |
| development | `1` (all)                   | none                        |
| staging     | `1`                         | keep errors/slow + baseline |
| production  | `1`                         | keep errors/slow + baseline |

```yaml
# otel-collector: keep every error + slow trace, sample the rest
processors:
  tail_sampling:
    policies:
      - { name: errors, type: status_code, status_code: { status_codes: [ERROR] } }
      - { name: slow, type: latency, latency: { threshold_ms: 1000 } }
      - { name: baseline, type: probabilistic, probabilistic: { sampling_percentage: 5 } }
```

## Metrics (Prometheus)

**Source of truth is the `@prometheus-io/client` pull endpoint** (`/metrics`), guarded by `MetricsIpAllowGuard`
(`METRICS_ALLOW_CIDRS`, reads `socket.remoteAddress`, fails closed; loopback is always allowed) — the standard Prometheus scrape
model for Kubernetes. The OTLP metric push in `start-tracing` is **off in the API**
(`OTEL_METRICS_EXPORT_ENABLED=false`) so the same series aren't counted by two pipelines; enable it
only for worker/scheduler, which have no `/metrics` endpoint. Key series:

- `http_requests_total`, `http_request_duration_seconds` (labels: method, **route template**,
  status_code — the route is `routeOptions.url` (`/api/v1/users/:id`), never the raw path, so
  label cardinality stays bounded)
- `bullmq_jobs_total`, `bullmq_job_duration_seconds`, `bullmq_queue_depth`
- `bullmq_oldest_waiting_job_age_seconds` — age of the oldest job that no worker has taken.
  `QueueNotConsumed` fires when it stays above 5 minutes for 5 minutes, also at low volume
- `bullmq_dlq_depth` — waiting plus failed jobs in each dead-letter queue; `DeadLetterQueueNotEmpty`
  fires when it stays above zero for 5 minutes. The api records it, so the alert still fires while the
  scheduler (and its `DlqMonitorTask` log line) is down
- `outbox_lag_seconds` — age of the oldest outbox event still inside its retry budget
- `outbox_parked_events` — undelivered outbox events that ran out of retry budget (parked rows)
- `cqrs_commands_total`, `cqrs_queries_total` (labels: name, status), `cqrs_duration_seconds` —
  per-use-case RED metrics recorded by the traced bus above (present only when `ENABLE_METRICS=true`)

**Global-state metrics are single-writer.** `bullmq_*`, `bullmq_queue_depth`, `bullmq_dlq_depth`, `outbox_lag_seconds`
and `outbox_parked_events` describe one shared truth in Redis/Postgres that every API replica
observes (the QueueEvents stream is a broadcast). Recording them on every replica would inflate
counters by the replica count and set each gauge N times to the same value. `MetricsLeaderService`
(Redis lease, compare-and-set + compare-and-extend) elects one collector leader; only the leader records
these series. Consequence for PromQL: because there is a single writer, aggregate normally —
`sum by (queue, status) (rate(bullmq_jobs_total[5m]))` for counters,
`max by (queue, state) (bullmq_queue_depth)` for the depth gauge. Per-replica series (`http_*`,
`cqrs_*`) are genuinely local — `sum` across replicas for those.

> **Never label a metric with `requestId`/`userId`/raw path** — unbounded cardinality melts
> Prometheus. Those identifiers belong in logs and traces, not metric labels.

Alert rules ship in `docker/prometheus/alert_rules.yml`; dashboards in
`docker/grafana/provisioning/dashboards/`.

## Health

Split for Kubernetes (`apps/api/.../health.controller.ts`):

- `GET /api/v1/health/live` — **liveness probe**. Process only, no dependencies. A failure here
  restarts the pod, so it must never depend on anything external.
- `GET /api/v1/health/ready` — **readiness probe**. Only what this pod needs to serve core traffic:
  DB primary + Redis (cache & queue). Deliberately **excludes** replica lag, queue depth, and
  pgbouncer.
- `GET /api/v1/health/dependencies` — **deep check for dashboards/alerting, NOT a probe**: BullMQ +
  pgbouncer + replication lag.
- `GET /api/v1/health` — full dependency check (DB + memory + Redis cache & queue).

> **Why the deep dependencies are off the readiness probe.** Every replica shares the same
> Postgres/Redis, so a shared-dependency blip (a 2 s replica-lag spike, a queue Redis reconnect)
> would flip **all** pods to NotReady at the same instant — Kubernetes then pulls every pod from the
> Service and you get a correlated, cluster-wide outage even though the app is perfectly able to
> serve. Readiness must answer only "can _this_ pod serve its core traffic?"; "is the wider system
> healthy?" is an alerting question, answered by `/health/dependencies`. Give the readiness probe a
> `failureThreshold` (e.g. 3) so a single slow check doesn't flap the pod out of rotation.

## Privacy & retention

Logs and traces carry personal data and cost money to store — both need an explicit policy, not
unbounded accumulation.

- **PII in logs**: `userId` (opaque UUID) and `req.remoteAddress` (an IP — personal data under GDPR)
  appear on request-scoped lines. Keep `userId` an **opaque id only** — never log email/username at
  top level (explicit-DTO mapping already keeps them out of response bodies; keep them out of logs
  too). Both fall in scope for DSAR/erasure, so they must live under a bounded retention window.
- **Retention** (set at the backend, the app does not enforce it): logs 14–30 days; traces ~7 days
  with error/slow traces kept longer via the Collector tail-sampling policy above; metrics ~15
  months downsampled. Without a retention policy, log/trace storage grows without bound and a breach
  exposes an ever-larger history.
- **Log volume**: probe noise is already dropped (`autoLogging.ignore`). At high RPS, raise the
  prod `LOG_LEVEL` (e.g. `warn`) or sample access logs — every-request `info` logging is the usual
  cause of log explosion.
- **Redaction is a deny-list** (`SENSITIVE_REDACT_PATHS`): it only censors known paths, so a newly
  added sensitive field is logged in clear until its path is added. Audit the list when new
  request/response shapes carry secrets.
- **A trace holds no query string.** A signed link or an OAuth callback carries its secret there.
  `startTracing()` and `startSentry()` remove the query from each span and breadcrumb, for incoming
  and outgoing requests. If you add an HTTP client with its own instrumentation, give that
  instrumentation the `recordSafeRequestUrl` hook. The `*-egress.spec.ts` files read the data that
  leaves the process.

## Resilience

- **Load shedding** — `@fastify/under-pressure` replies `503` (problem+json, `Retry-After`)
  when the event loop stalls past 1 s, so a load balancer drains the instance instead of
  queueing work it can't serve.
- **Compression** — `@fastify/compress` gzips JSON/GraphQL responses over 1 KB.
- **Rate limiting** — two-tier `@fastify/rate-limit` on `/api/auth/*` (see `docs/security.md`).

## Sentry and OpenTelemetry

If you enable both `OTEL_ENABLED=true` and Sentry tracing, two independent tracing pipelines run.
They produce unrelated trace ids. The supported configuration is errors-only Sentry with OTel: set
`SENTRY_TRACES_SAMPLE_RATE=0` in that deployment. The app prints a boot warning when it detects the
conflicting configuration. Sentry errors still correlate through the `requestId` tag that every
capture site adds.

Better Auth catches its own failures and answers them without throwing, so they do not reach the
request handler of the API. The log bridge of Better Auth (`logBetterAuth` in
`libs/infra/src/auth/lib/better-auth.config.ts`) sends a report at error level to Sentry only when
it carries an `Error` object, with the `requestId` and the `correlationId` of the request as tags. A
report without an `Error` object, and every warning, stays in the log. An error that the client causes
also stays in the log: an invalid OAuth state, an invalid OAuth callback request and an `APIError`
with a status below 500. A request whose handler the
watchdog answered with `503` produces one event. A handler that only finishes after that produces a
warning and no other event; a handler that fails after it is reported.

## How-to: enable, explore, extend

### Enable the local stack

Observability is **opt-in**. Two env flags control it. Both are off by default.

```bash
OTEL_ENABLED=true                                   # boots the OpenTelemetry SDK (traces)
OTEL_EXPORTER_OTLP_ENDPOINT=http://otel-collector:4318
ENABLE_METRICS=true                                 # exposes /metrics for Prometheus
METRICS_ALLOW_CIDRS=172.16.0.0/12                   # let the Prometheus container scrape /metrics
```

Bring the whole stack up (app + OTel Collector + Jaeger + Prometheus + Loki + Alloy + Grafana), all UIs bound to
`127.0.0.1` only:

```bash
./scripts/build-dev.sh --with-obs
```

The overlay is `docker/compose.observability.yml`. Alloy discovers only the containers whose Compose
project label matches `COMPOSE_PROJECT_NAME`. Request, correlation and trace ids stay JSON fields, not
Loki labels, to prevent unbounded cardinality. The read-only Docker socket mount is for this local
overlay only. In Kubernetes or managed production, use the native log agent of the platform. The
overlay also enables OTel in the api, worker and scheduler, pushes the metrics of the background
processes and enables the API `/metrics` endpoint for the scraper on the Docker bridge. You do not
need more `.env` toggles for a local end-to-end run.

The overlay is for local development and demos. In production, use a managed service or a dedicated
cluster. Do not expose these UIs on a public port: they have no authentication of their own.

UIs (on a remote host, open them through an SSH tunnel, see [Deployment](./deployment.md#viewing-logs--errors-on-a-headless-server)):

| UI         | URL                    | Notes                         |
| ---------- | ---------------------- | ----------------------------- |
| Jaeger     | http://localhost:16686 | traces                        |
| Prometheus | http://localhost:9090  | metrics + `/alerts` for rules |
| Grafana    | http://localhost:3001  | dashboards (admin / admin)    |
| OTel gRPC  | localhost:4317         | OTLP receiver                 |
| OTel HTTP  | localhost:4318         | OTLP receiver                 |

> Metric export is a **separate** flag from tracing. `OTEL_METRICS_EXPORT_ENABLED` pushes OTLP
> metrics and must stay **off in the API** (`@prometheus-io/client` `/metrics` is the source of truth — two
> pipelines double-count). Turn it on only for worker/scheduler, which have no scrape endpoint.

### Explore

- **Trace → logs**: every log line carries `trace_id`/`span_id` (OTel pino instrumentation) plus
  `requestId`/`correlationId`/`userId` (CLS mixin). Copy a `trace_id` from a log and paste it into
  Jaeger's "Lookup by Trace ID".
- **Search → span**: in Jaeger pick the service (`nestjs-fastify-api` / `-worker` / `-scheduler`),
  "Find Traces", open one to see the HTTP → CQRS → `pg.query` / `ioredis` span tree.
- **Metrics**: Prometheus → Graph → e.g. `sum by (route) (rate(http_requests_total[5m]))`. Alert
  rules and their state live under `/alerts`.
- **Dashboards**: Grafana ships **API Overview** (request rate by status, p99 latency per route,
  5xx ratio, outbox lag, parked outbox events) and **Queue Health**, both provisioned from
  `docker/grafana/provisioning/`.

### Add a metric

All series live on `MetricsService` (`apps/api/src/common/metrics/metrics.service.ts`). Register the
collector once and record from where the event happens.

```ts
// metrics.service.ts — declare the series
readonly widgetsBuilt = new Counter({
  name: 'widgets_built_total',
  help: 'Widgets built by outcome',
  labelNames: ['outcome'] as const, // NEVER requestId/userId/raw path — unbounded cardinality
  registers: [this.registry],
});
```

```ts
// where the work happens
this.metrics.widgetsBuilt.inc({ outcome: 'ok' });
```

**Label rules**: bounded values only. HTTP `route` uses the **route template** (`/users/:id`), never
the raw path (`http-metrics.hook.ts`). Put high-cardinality identifiers in logs/traces, not labels.

#### Global-state metric → gate on the leader

If the metric describes one shared truth read from Redis/Postgres, or is driven by a BullMQ
`QueueEvents` broadcast, every API replica would record it and inflate the value by the replica
count. Gate recording on the collector leader:

```ts
constructor(/* … */ private readonly leader: MetricsLeaderService) {}

@Interval(30_000)
async collect(): Promise<void> {
  if (!this.leader.isLeader()) return; // single writer — see queue-depth.collector.ts
  // read shared state, set the gauge
}
```

A gated **gauge** must also register `leader.onLeadershipLost(() => gauge.reset())`. A gauge keeps
its last value per replica. An ex-leader that only stops writing exports its final value forever, and
a scrape of the old and new leader counts the value twice. Counters need no reset. The lease is
`RedisLeaderLease` in `@nestjs-fastify-nx/infra/redis`, shared with `SchedulerLeaderService`. Do not
write a second lease.

Per-replica series (`http_*`, `cqrs_*`) stay **ungated**. PromQL then aggregates normally:
`sum(rate(...))` for counters, `max by (...)` for a leader-written gauge.

### Add a trace span

HTTP, Postgres, ioredis, GraphQL and socket.io are auto-instrumented — you get those spans for free.
For business logic, the CQRS bus (`libs/core`) already wraps every command/query in a
`command.<Name>` / `query.<Name>` span. To trace anything else, use the OTel API:

```ts
import { trace } from '@opentelemetry/api';

const tracer = trace.getTracer('my-context');
await tracer.startActiveSpan('rebuild-index', async (span) => {
  try {
    await doWork();
  } catch (err) {
    span.recordException(err as Error);
    throw err;
  } finally {
    span.end(); // always end on every path
  }
});
```

Do **not** re-span HTTP/DB/redis (already auto-instrumented — you'd double-span).

### Add a structured log field

Request-scoped fields flow through the CLS store, surfaced by the pino `mixin`
(`libs/infra/src/observability/lib/pino-logger-config.ts`) on **every** log line in the request —
handlers, repositories, listeners — not just the HTTP access log. Add a field to
`RequestContextStore` + set it in the CLS setup (`logging.module.ts`); the mixin picks it up.

**Never** log a raw client-supplied id without validation (`sanitizeClientId`, `request-id.ts`) —
newlines enable log injection and repeated values corrupt correlation. Keep
`TRUST_INBOUND_REQUEST_ID=false` at a public edge; use `X-Correlation-Id` for caller-owned flows.
Add sensitive keys to `SENSITIVE_REDACT_PATHS`
(`libs/shared/src/lib/logger-redact.ts`); it is a **deny-list**, so a new secret field is logged in
clear until its path is added.

### Add an alert rule

Edit `docker/prometheus/alert_rules.yml`, then validate before committing:

```bash
docker run --rm --entrypoint promtool \
  -v "$(pwd)/docker/prometheus/alert_rules.yml:/rules.yml:ro" \
  prom/prometheus:v3.3.0 check rules /rules.yml
```

Reload Prometheus without a restart: `curl -X POST http://localhost:9090/-/reload`
(`--web.enable-lifecycle` is already set). Wire an Alertmanager under `alerting:` to route to
Slack/PagerDuty in a real deployment.

### Add / edit a Grafana dashboard

Dashboards are provisioned JSON under `docker/grafana/provisioning/dashboards/`. Edit in the Grafana
UI, export the JSON (Share → Export → Save to file), and commit it back. The `cqrs_commands_total` /
`cqrs_queries_total` / `cqrs_duration_seconds` series are exported but not yet dashboarded — a good
starting point for a per-use-case RED panel.

### Verify a change end-to-end

Drive the real signal, don't just unit-test. After enabling the stack:

```bash
# metrics: route is a template, no PII labels
curl -s localhost:3000/metrics | grep -E 'http_requests_total|route='
# trace pipeline: traces reach Jaeger
curl -s 'http://localhost:16686/api/traces?service=nestjs-fastify-api&limit=1' | grep traceID
# leader lease (single-writer metrics) — redis-queue listens on 6380
docker exec <project>-redis-queue-1 redis-cli -p 6380 GET bull:metrics:collector-leader
# alert rules parse and evaluate
curl -s http://localhost:9090/api/v1/rules | grep -o '"health":"[a-z]*"'
```
