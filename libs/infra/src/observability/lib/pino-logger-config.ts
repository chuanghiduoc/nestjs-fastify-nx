import { hostname } from 'node:os';
import { RequestMethod } from '@nestjs/common';
import type { Params } from 'nestjs-pino';
import type { LogFn, Logger } from 'pino';
import { ClsServiceManager } from 'nestjs-cls';
import type { RequestContextStore } from '@nestjs-fastify-nx/core';
import {
  SENSITIVE_REDACT_CENSOR,
  SENSITIVE_REDACT_PATHS,
  safeErrorSummary,
  sanitizeUrlForLogging,
  serializeErrorSafely,
  stringEnv,
} from '@nestjs-fastify-nx/shared';

// Runs on every log line regardless of call site (handlers, repositories, listeners — not
// just the per-request HTTP access log), since pino invokes `mixin` at write time for the
// whole logger tree, not only the pino-http child logger. ClsServiceManager reads the CLS
// AsyncLocalStorage directly (no DI), so this stays a no-op in apps that never seed the
// store (worker, scheduler) instead of throwing. @opentelemetry/instrumentation-pino wraps
// (not replaces) an existing `mixin`, so trace_id/span_id from OTel are additive to this.
function requestContextMixin(): Record<string, string> {
  const store = ClsServiceManager.getClsService<RequestContextStore>()?.get();
  if (!store) return {};

  const fields: Record<string, string> = {};
  if (store.requestId) fields['requestId'] = store.requestId;
  if (store.correlationId) fields['correlationId'] = store.correlationId;
  if (store.userId) fields['userId'] = store.userId;
  if (store.organizationId) fields['organizationId'] = store.organizationId;
  return fields;
}

// Probes hit on a fixed interval and would bury real traffic; the OTel trace still records them.
// `url` alone is not enough: as Nest middleware the logger sees it with the mount point stripped
// ('/'), so resolve the path like `FastifyAdapter.getRequestOriginalUrl` does.
function isNoisyProbe(req: { url?: string; originalUrl?: string }): boolean {
  const url = req.originalUrl || req.url;
  if (!url) return false;
  const path = url.split('?', 1)[0];
  return path === '/metrics' || path.startsWith('/api/v1/health');
}

const MAX_LOGGED_FRAMES = 10;

function stackFrames({ message, stack = '' }: Error): string[] {
  return stack
    .slice(stack.indexOf(message) + message.length)
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith('at '))
    .slice(0, MAX_LOGGED_FRAMES);
}

function serializeLoggedError(logged: unknown): Record<string, unknown> {
  const { raw } = Object(logged) as { raw?: unknown };
  const error = raw instanceof Error ? raw : logged;
  const safe = serializeErrorSafely(error);
  return error instanceof Error ? { ...safe, frames: stackFrames(error) } : { ...safe };
}

function replaceMissingText(this: Logger, args: Parameters<LogFn>, log: LogFn): void {
  const [fields, text] = args as [unknown, unknown?];
  const { err } = Object(fields) as { err?: unknown };
  const isTextMissing = text === undefined && err instanceof Error;
  log.apply(this, isTextMissing ? [fields, safeErrorSummary(err)] : args);
}

export function buildPinoLoggerConfig(): Params {
  const isProduction = process.env['NODE_ENV'] === 'production';
  const prettyLogs = !isProduction && process.env['LOG_PRETTY'] !== 'false';
  const service = stringEnv('OTEL_SERVICE_NAME', 'app');
  const env = process.env['NODE_ENV'] ?? 'development';

  return {
    // nestjs-pino's backward-compatible default is `*`, which Nest 11 has to
    // auto-convert on Fastify 5. Use the named optional wildcard for every HTTP method.
    forRoutes: [{ path: '{*splat}', method: RequestMethod.ALL }],
    pinoHttp: {
      transport: prettyLogs
        ? { target: 'pino-pretty', options: { colorize: true, singleLine: true } }
        : undefined,
      level: stringEnv('LOG_LEVEL', 'info'),
      // Service identity on every line for filtering; trace_id/span_id come from the OTel
      // pino instrumentation (start-tracing.ts).
      base: { service, env, pid: process.pid, hostname: hostname() },
      // requestId/correlationId/userId on every line app-wide — see requestContextMixin().
      mixin: requestContextMixin,
      hooks: { logMethod: replaceMissingText },
      // Structured logs use a string level label; pino-pretty expects the numeric level.
      formatters: !prettyLogs ? { level: (label) => ({ level: label }) } : undefined,
      // Dev access logs come from dev-request-logger.ts instead.
      autoLogging: isProduction ? { ignore: isNoisyProbe } : false,
      // Request essentials only, not the full header/body dump — smaller lines, smaller PII surface.
      // `remoteAddress` is the raw TCP peer (pod IP behind a proxy); pair with X-Forwarded-For
      // upstream if you need the client IP. Error messages/stacks are excluded because drivers
      // and HTTP clients routinely embed credentials or response bodies in them.
      serializers: {
        err: serializeLoggedError,
        req: (req: { method?: string; url?: string; remoteAddress?: string }) => ({
          method: req.method,
          url: sanitizeUrlForLogging(req.url),
          remoteAddress: req.remoteAddress,
        }),
        res: (res: { statusCode?: number }) => ({ statusCode: res.statusCode }),
      },
      redact: { paths: SENSITIVE_REDACT_PATHS, censor: SENSITIVE_REDACT_CENSOR },
    },
  };
}
