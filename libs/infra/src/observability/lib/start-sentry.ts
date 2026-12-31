import { subscribe } from 'node:diagnostics_channel';
import type { IncomingMessage } from 'node:http';
import * as Sentry from '@sentry/nestjs';
import { nodeProfilingIntegration } from '@sentry/profiling-node';
import {
  safeErrorSummary,
  sanitizeSensitiveText,
  sanitizeUrlForLogging,
} from '@nestjs-fastify-nx/shared';

export interface StartSentryOptions {
  readonly serviceName: string;
  readonly profiling?: boolean;
  readonly tracesSampleRateDefault?: number;
  readonly reportsRepeatedErrors?: boolean;
}

// Defense-in-depth key-name redaction on every Sentry event (dataCollection already
// withholds user, cookie and payload data). Covers auth secrets and direct PII so a stray
// breadcrumb or `extra` field never ships credentials or personal data off-box.
const SENSITIVE_KEY =
  /authorization|password|token|secret|cookie|api[-_]?key|email|phone|ssn|credit[-_]?card|card[-_]?number|tax[-_]?id/i;
const MAX_SCRUB_DEPTH = 8;

function scrub(value: unknown, depth = 0, seen = new WeakSet<object>()): void {
  if (!value || typeof value !== 'object' || depth >= MAX_SCRUB_DEPTH || seen.has(value)) return;
  seen.add(value);

  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_KEY.test(key)) {
      (value as Record<string, unknown>)[key] = '[Filtered]';
    } else if (typeof child === 'string') {
      (value as Record<string, unknown>)[key] = /(^|\.)(url|uri|request_url|path)(\.full)?$/i.test(
        key,
      )
        ? sanitizeUrlForLogging(child)
        : sanitizeSensitiveText(child);
    } else {
      scrub(child, depth + 1, seen);
    }
  }
}

function dropRedisArguments(attributes: Record<string, unknown> | undefined): void {
  if (attributes?.['db.system.name'] === 'redis') delete attributes['db.query.text'];
}

const REPEATED_ERROR_FILTER = 'Dedupe';
const PRODUCTION_SAMPLE_RATE_CAP = 0.1;
const DEV_SAMPLE_RATE_CAP = 1;
const DEFAULT_TRACES_SAMPLE_RATE = 0.01;

function dropInboundTraceContext(message: unknown): void {
  const { headers } = (message as { request: IncomingMessage }).request;
  delete headers['sentry-trace'];
  delete headers['baggage'];
}

function ignoreInboundTraceContext(): void {
  if (process.env['OTEL_TRUST_INBOUND_TRACEPARENT'] === 'true') return;
  subscribe('http.server.request.start', dropInboundTraceContext);
}

type SentryIntegration = ReturnType<typeof nodeProfilingIntegration>;

function selectIntegrations(
  defaults: SentryIntegration[],
  { profiling, reportsRepeatedErrors }: StartSentryOptions,
): SentryIntegration[] {
  const kept = reportsRepeatedErrors
    ? defaults.filter(({ name }) => name !== REPEATED_ERROR_FILTER)
    : defaults;
  return profiling ? [...kept, nodeProfilingIntegration()] : kept;
}

export function startSentry(options: StartSentryOptions): boolean {
  const dsn = process.env['SENTRY_DSN'];
  if (!dsn) return false;

  const isProduction = process.env['NODE_ENV'] === 'production';
  const cap = isProduction ? PRODUCTION_SAMPLE_RATE_CAP : DEV_SAMPLE_RATE_CAP;
  const fallbackRate = options.tracesSampleRateDefault ?? DEFAULT_TRACES_SAMPLE_RATE;
  const parsed = Number(process.env['SENTRY_TRACES_SAMPLE_RATE'] ?? fallbackRate);
  const tracesSampleRate = Math.max(
    0,
    Math.min(Number.isFinite(parsed) ? parsed : fallbackRate, cap),
  );

  if (process.env['OTEL_ENABLED'] === 'true' && tracesSampleRate > 0) {
    process.stderr.write(
      '[sentry] OTEL_ENABLED=true with Sentry performance tracing enabled — two independent ' +
        'tracing pipelines will run. Set SENTRY_TRACES_SAMPLE_RATE=0 to keep errors only.\n',
    );
  }

  ignoreInboundTraceContext();
  Sentry.init({
    dsn,
    environment: process.env['SENTRY_ENVIRONMENT'] ?? process.env['NODE_ENV'] ?? 'development',
    release: process.env['SENTRY_RELEASE'] || process.env['OTEL_SERVICE_VERSION'],
    initialScope: { tags: { service: options.serviceName } },
    tracesSampleRate,
    profileSessionSampleRate: options.profiling ? Math.min(PRODUCTION_SAMPLE_RATE_CAP, cap) : 0,
    profileLifecycle: 'trace',
    integrations: (defaults) => selectIntegrations(defaults, options),
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpBodies: [],
      urlQueryParams: false,
      databaseQueryData: false,
      queues: false,
      stackFrameVariables: false,
      graphQL: { document: false, variables: false },
      genAI: { inputs: false, outputs: false },
    },
    beforeSend(event) {
      scrub(event);
      return event;
    },
    beforeSendSpan(span) {
      scrub(span);
      dropRedisArguments(span.attributes);
      return span;
    },
  });
  return true;
}

export function reportFailure(error: unknown, tags: Record<string, string>): void {
  Sentry.captureException(error, { tags });
}

export async function reportFatalError(error: unknown, serviceName: string): Promise<void> {
  const rendered = safeErrorSummary(error);
  process.stderr.write(`[${serviceName}] fatal bootstrap error: ${rendered}\n`);
  Sentry.captureException(error, { tags: { service: serviceName, phase: 'bootstrap' } });
  await Sentry.flush(2_000).catch(() => false);
  // Hard exit, not just exitCode: open Prisma/ioredis sockets from a partial boot keep the event
  // loop alive, so the process would hang instead of exiting for the orchestrator to restart.
  process.exit(1);
}
