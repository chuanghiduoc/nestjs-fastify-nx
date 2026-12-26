import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import type { FastifyAdapter } from '@nestjs/platform-fastify';
import { GqlArgumentsHost, GqlContextType } from '@nestjs/graphql';
import * as Sentry from '@sentry/nestjs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { FastifyError, FastifyReply, FastifyRequest } from 'fastify';
import { I18nService } from 'nestjs-i18n';
import { DomainException, type DomainErrorKind } from '@nestjs-fastify-nx/core';
import { ERROR_CODES, I18N_KEYS, type ValidationErrorItemDto } from '@nestjs-fastify-nx/contracts';
import { resolveRequestLocale, translateOrFallback } from '@nestjs-fastify-nx/infra/i18n';
import { sanitizeUrlForLogging } from '@nestjs-fastify-nx/shared';
import {
  buildProblemDetails,
  statusCode,
  statusTitle,
  PROBLEM_CONTENT_TYPE,
  type HealthChecks,
} from './problem-details.helper';
import { resolveFastifyCode, resolveFastifyStatus } from './fastify-error-handler';
import { ClientGraphqlError } from '../../graphql/client-graphql-error';

type RawWithIds = IncomingMessage & { requestId?: string; correlationId?: string };

interface NormalizedError {
  status: number;
  title: string;
  detail?: string;
  code: string;
  args?: Record<string, unknown>;
  errors?: ValidationErrorItemDto[];
  checks?: HealthChecks;
}

// Maps the HTTP status → i18n key used when a NestJS built-in exception ships only a raw English `message`.
const HTTP_STATUS_TO_I18N_KEY: Record<number, string> = {
  [HttpStatus.BAD_REQUEST]: I18N_KEYS.common.bad_request,
  [HttpStatus.UNAUTHORIZED]: I18N_KEYS.common.unauthorized,
  [HttpStatus.FORBIDDEN]: I18N_KEYS.common.forbidden,
  [HttpStatus.NOT_FOUND]: I18N_KEYS.common.not_found,
  [HttpStatus.CONFLICT]: I18N_KEYS.common.conflict,
  [HttpStatus.PAYLOAD_TOO_LARGE]: I18N_KEYS.common.payload_too_large,
  [HttpStatus.UNSUPPORTED_MEDIA_TYPE]: I18N_KEYS.common.unsupported_media_type,
  [HttpStatus.UNPROCESSABLE_ENTITY]: I18N_KEYS.common.unprocessable_entity,
  [HttpStatus.TOO_MANY_REQUESTS]: I18N_KEYS.common.too_many_requests,
  [HttpStatus.INTERNAL_SERVER_ERROR]: I18N_KEYS.common.internal_server_error,
  [HttpStatus.SERVICE_UNAVAILABLE]: I18N_KEYS.common.service_unavailable,
  [HttpStatus.GATEWAY_TIMEOUT]: I18N_KEYS.common.request_timeout,
};

// Safety-net for Prisma errors that reach the global filter unhandled — maps the well-known codes to a
// correct client status instead of a blanket 500. The raw Prisma message (which can name tables,
// columns, and constraints) is NEVER sent to the client: only the mapped status/code/title go out, and
// the full error is logged server-side. Explicit domain handling (DomainException, per-handler
// try/catch) still takes precedence — this only fires when nothing else classified the error.
const PRISMA_ERROR_MAP: Record<string, { status: number; code: string }> = {
  P2002: { status: HttpStatus.CONFLICT, code: ERROR_CODES.CONFLICT }, // unique constraint violation
  P2003: { status: HttpStatus.CONFLICT, code: ERROR_CODES.CONFLICT }, // foreign-key constraint violation
  P2025: { status: HttpStatus.NOT_FOUND, code: ERROR_CODES.NOT_FOUND }, // record required but not found
  P2023: { status: HttpStatus.BAD_REQUEST, code: ERROR_CODES.BAD_REQUEST }, // inconsistent column data (e.g. malformed UUID)
  P2028: { status: HttpStatus.SERVICE_UNAVAILABLE, code: ERROR_CODES.SERVICE_UNAVAILABLE }, // transaction API error/timeout
  P2024: { status: HttpStatus.SERVICE_UNAVAILABLE, code: ERROR_CODES.SERVICE_UNAVAILABLE }, // connection-pool timeout
};

const UNAVAILABLE_FAILURE_KINDS = new Set([
  'DatabaseNotReachable',
  'ConnectionClosed',
  'SocketTimeout',
  'TooManyConnections',
]);
const UNAVAILABLE_SQL_STATE = /^(?:08|53|57P)/;
const CONNECTION_FAILURE_MESSAGE =
  /^(?:timeout exceeded when trying to connect|Connection terminated|Client has encountered a connection error)/;
const MAX_CAUSE_DEPTH = 4;

interface DatabaseFailure {
  readonly message?: unknown;
  readonly cause?: unknown;
  readonly meta?: {
    readonly driverAdapterError?: {
      readonly cause?: { readonly kind?: unknown; readonly originalCode?: unknown };
    };
  };
}

export function isDatabaseUnavailable(exception: unknown, depth = 0): boolean {
  if (typeof exception !== 'object' || exception === null || depth > MAX_CAUSE_DEPTH) return false;
  const { message, cause, meta } = exception as DatabaseFailure;
  const failure = meta?.driverAdapterError?.cause;
  return (
    UNAVAILABLE_FAILURE_KINDS.has(String(failure?.kind)) ||
    UNAVAILABLE_SQL_STATE.test(String(failure?.originalCode)) ||
    CONNECTION_FAILURE_MESSAGE.test(String(message)) ||
    isDatabaseUnavailable(cause, depth + 1)
  );
}

// Structural detection (not `instanceof`) so the filter needs no compile-time dependency on
// @prisma/client internals. Matches Prisma's known-request errors, which always carry a `Pxxxx` code.
export function isPrismaKnownError(
  exception: unknown,
): exception is { code: string; name: string } {
  return (
    typeof exception === 'object' &&
    exception !== null &&
    (exception as { name?: unknown }).name === 'PrismaClientKnownRequestError' &&
    typeof (exception as { code?: unknown }).code === 'string' &&
    /^P\d{4}$/.test((exception as { code: string }).code)
  );
}

// Prisma has several error classes without a Pxxxx code (validation, initialization,
// unknown-request, and Rust-engine errors). Their messages can still contain SQL,
// table/column names, hostnames, and connection details, so they must be treated as
// internal failures in every environment, including local development.
export function isPrismaError(exception: unknown): exception is { name: string } {
  return (
    typeof exception === 'object' &&
    exception !== null &&
    typeof (exception as { name?: unknown }).name === 'string' &&
    (exception as { name: string }).name.startsWith('PrismaClient')
  );
}

const FIELD_PATH_PLACEHOLDER = '__nestjs_fastify_nx_field_path__';

@Catch()
export class GlobalExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(GlobalExceptionFilter.name);

  constructor(
    private readonly i18n: I18nService,
    private readonly adapterHost: HttpAdapterHost<FastifyAdapter>,
  ) {}

  async catch(exception: unknown, host: ArgumentsHost): Promise<void> {
    // Mercurius owns GraphQL error formatting — re-throw into the GraphQL envelope.
    if (host.getType<GqlContextType>() === 'graphql') {
      const { req } = GqlArgumentsHost.create(host).getContext<{ req: FastifyRequest }>();
      throw await this.toGraphqlFailure(exception, req);
    }

    const ctx = host.switchToHttp();
    const { httpAdapter } = this.adapterHost;
    const response = ctx.getResponse<FastifyReply | ServerResponse>();
    const request = ctx.getRequest<FastifyRequest | RawWithIds>();
    const raw: RawWithIds = 'raw' in request ? request.raw : request;
    const lang = resolveRequestLocale(request);
    const safeUrl = sanitizeUrlForLogging(httpAdapter.getRequestUrl(raw));

    const normalized = normalizeException(exception);
    await this.translateNormalized(normalized, lang);

    this.reportHttpFailure(exception, normalized, { url: safeUrl, raw });

    if (httpAdapter.isHeadersSent(response)) return;

    httpAdapter.setHeader(response, 'content-type', PROBLEM_CONTENT_TYPE);
    httpAdapter.reply(
      response,
      buildProblemDetails({
        status: normalized.status,
        title: normalized.title,
        detail: normalized.detail,
        code: normalized.code,
        instance: safeUrl,
        requestId: raw.requestId,
        errors: normalized.errors,
        checks: normalized.checks,
      }),
      normalized.status,
    );
  }

  private async toGraphqlFailure(exception: unknown, request: FastifyRequest): Promise<unknown> {
    const normalized = normalizeException(exception);
    if (normalized.status >= HttpStatus.INTERNAL_SERVER_ERROR) return exception;
    await this.translateNormalized(normalized, resolveRequestLocale(request));
    this.reportHttpFailure(exception, normalized, {
      url: sanitizeUrlForLogging(request.url),
      raw: request.raw,
    });
    return new ClientGraphqlError(normalized.detail ?? normalized.title, normalized);
  }

  private reportHttpFailure(
    exception: unknown,
    { status, code, checks }: NormalizedError,
    { url, raw }: { url: string | undefined; raw: RawWithIds },
  ): void {
    if (checks) {
      this.logger.warn({ url, checks }, 'Health check reported a failing dependency');
      return;
    }
    if (status >= 500) {
      this.logger.error({ err: exception, url }, 'Unhandled exception');
      Sentry.captureException(exception, {
        tags: { requestId: raw.requestId, correlationId: raw.correlationId },
      });
      return;
    }
    if (status === HttpStatus.UNAUTHORIZED || status === HttpStatus.FORBIDDEN) {
      this.logger.warn({ statusCode: status, url, code }, 'Auth rejected request');
      return;
    }
    if (isPrismaKnownError(exception)) {
      // A Prisma error mapped to a 4xx would otherwise be swallowed silently — log the code (safe;
      // no schema detail) so an unhandled DB condition reaching the global filter stays observable.
      this.logger.warn(
        { prismaCode: exception.code, statusCode: status, url, code },
        'Prisma error mapped to client response by global filter',
      );
    }
  }

  // Mutates the normalized payload in place — title, detail, and per-violation messages all get the locale-resolved text. The original key is kept on errors[].messageKey for client persistence.
  private async translateNormalized(normalized: NormalizedError, lang: string): Promise<void> {
    normalized.title = await this.maybeTranslate(normalized.title, lang, normalized.args);
    if (normalized.detail) {
      normalized.detail = await this.maybeTranslate(normalized.detail, lang, normalized.args);
    } else {
      const fallbackKey = HTTP_STATUS_TO_I18N_KEY[normalized.status];
      if (fallbackKey) {
        normalized.detail = await translateOrFallback(this.i18n, fallbackKey, { lang });
      }
    }

    if (normalized.errors) {
      for (const item of normalized.errors) {
        if (item.messageKey) {
          const translated = await translateOrFallback(this.i18n, item.messageKey, {
            lang,
            args: { path: FIELD_PATH_PLACEHOLDER, ...normalized.args, ...(item.constraint ?? {}) },
          });
          item.message = translated.split(FIELD_PATH_PLACEHOLDER).join(item.path);
        }
      }
    }
  }

  // Treats any dotted string as a candidate i18n key; on miss the original literal flows through unchanged.
  private async maybeTranslate(
    value: string,
    lang: string,
    args?: Record<string, unknown>,
  ): Promise<string> {
    if (!value.includes('.')) return value;
    return translateOrFallback(this.i18n, value, { lang, args });
  }
}

interface HttpExceptionResponseObject {
  message?: string | string[];
  error?: string;
  code?: string;
  title?: string;
  messageKey?: string;
  // Interpolation arguments for `messageKey` — keys here fill `{placeholder}` slots in the translated string.
  args?: Record<string, unknown>;
  errors?: ValidationErrorItemDto[];
}

// A domain failure carries no HTTP status — the transport assigns one. 400 is for input that could
// not be parsed, 422 for input that parsed but broke a rule (RFC 9110 §15.5.21).
const DOMAIN_KIND_STATUS: Record<DomainErrorKind, HttpStatus> = {
  malformed: HttpStatus.BAD_REQUEST,
  validation: HttpStatus.UNPROCESSABLE_ENTITY,
  conflict: HttpStatus.CONFLICT,
  not_found: HttpStatus.NOT_FOUND,
  forbidden: HttpStatus.FORBIDDEN,
  unavailable: HttpStatus.SERVICE_UNAVAILABLE,
};

export function normalizeException(exception: unknown): NormalizedError {
  if (exception instanceof DomainException) return fromDomainException(exception);
  if (isDatabaseUnavailable(exception)) {
    return {
      status: HttpStatus.SERVICE_UNAVAILABLE,
      title: statusTitle(HttpStatus.SERVICE_UNAVAILABLE),
      code: ERROR_CODES.SERVICE_UNAVAILABLE,
    };
  }
  if (isFastifyLevelError(exception)) return fromFastifyError(exception);
  if (isPrismaError(exception)) return fromPrismaError(exception);
  if (exception instanceof HttpException) return fromHttpException(exception);
  return {
    status: HttpStatus.INTERNAL_SERVER_ERROR,
    title: I18N_KEYS.common.internal_server_error,
    detail: I18N_KEYS.common.internal_server_error,
    code: ERROR_CODES.INTERNAL_SERVER_ERROR,
  };
}

function fromDomainException(exception: DomainException): NormalizedError {
  return {
    status: DOMAIN_KIND_STATUS[exception.kind],
    title: exception.title,
    // messageKey only: the Error message is the untranslated English copy of the first violation,
    // and using it as a fallback would skip translateNormalized's status-based localized default.
    detail: exception.messageKey,
    code: exception.code,
    args: exception.args,
    errors: exception.violations,
  };
}

function fromFastifyError(exception: FastifyError): NormalizedError {
  const status = resolveFastifyStatus(exception);
  const problem = exception as FastifyError & { title?: string; detail?: string; code?: string };
  const title = problem.title ?? statusTitle(status);
  return {
    status,
    title,
    detail: status >= 500 ? title : (problem.detail ?? problem.message ?? title),
    code:
      problem.code && !problem.code.startsWith('FST_')
        ? problem.code
        : resolveFastifyCode(exception, status),
  };
}

function fromPrismaError(exception: { name: string }): NormalizedError {
  // Prisma safety-net: only MAPPED codes are reclassified; an unmapped Prisma error becomes the
  // redacted 500 below (it is an unexpected fault, not a client-correctable condition). Detail is
  // left undefined so translateNormalized fills a generic localized message — the raw Prisma message
  // is never surfaced.
  const mapped = isPrismaKnownError(exception) ? PRISMA_ERROR_MAP[exception.code] : undefined;
  if (mapped) return { ...mapped, title: statusTitle(mapped.status) };

  // Never expose an unmapped Prisma message, even when NODE_ENV is development.
  // Developers still receive the full error through the structured server log/Sentry.
  return {
    status: HttpStatus.INTERNAL_SERVER_ERROR,
    title: statusTitle(HttpStatus.INTERNAL_SERVER_ERROR),
    detail: I18N_KEYS.common.internal_server_error,
    code: ERROR_CODES.INTERNAL_SERVER_ERROR,
  };
}

function fromHttpException(exception: HttpException): NormalizedError {
  const status = exception.getStatus();
  const res = exception.getResponse();
  const title = statusTitle(status);
  const code = statusCode(status);
  const redacted: NormalizedError = { status, title, detail: title, code };

  const healthChecks = extractFailingHealthChecks(res);
  if (healthChecks) {
    return {
      ...redacted,
      detail: `Unhealthy dependencies: ${Object.keys(healthChecks).join(', ')}`,
      checks: healthChecks,
    };
  }

  // Any 5xx HttpException is an unclassified server fault, not a deliberate client-facing 4xx —
  // its `message`/`res` may carry internals (stack fragments, driver errors, file paths). Mirrors
  // the redaction already applied to non-HttpException and Fastify-level errors above.
  // A messageKey is still developer-controlled and its args can interpolate runtime data. Treating
  // it as proof that an arbitrary 5xx body is public-safe turns redaction into a convention rather
  // than an enforceable boundary. Health probes above are the sole structured 5xx exception.
  if (status >= 500) return redacted;

  if (typeof res === 'string') return { ...redacted, detail: res };
  return fromHttpBody(res, redacted, exception.message);
}

function fromHttpBody(
  body: HttpExceptionResponseObject,
  defaults: NormalizedError,
  fallbackDetail: string,
): NormalizedError {
  const title = typeof body.title === 'string' ? body.title : defaults.title;
  const code = typeof body.code === 'string' ? body.code : defaults.code;
  // body.messageKey wins over message — domain code that throws with a key gets translated; raw NestJS exceptions fall back to their message string.
  const detailSource = body.messageKey ?? body.message;
  const base = { status: defaults.status, title, args: body.args };

  if (Array.isArray(body.errors) && body.errors.length > 0) {
    return {
      ...base,
      detail: typeof detailSource === 'string' ? detailSource : I18N_KEYS.validation.failed_detail,
      code: code === defaults.code ? ERROR_CODES.VALIDATION_FAILED : code,
      errors: body.errors,
    };
  }

  const detail = Array.isArray(detailSource) ? detailSource.join('; ') : detailSource;
  return { ...base, code, detail: typeof detail === 'string' ? detail : fallbackDetail };
}

// @nestjs/terminus throws ServiceUnavailableException whose response is the HealthCheckResult
// ({ status, info, error, details }). Returns its failing indicators so the filter can surface them
// as a `checks` extension instead of flattening the 503 to a bare "Service Unavailable".
export function extractFailingHealthChecks(res: unknown): HealthChecks | undefined {
  if (!res || typeof res !== 'object') return undefined;
  const candidate = res as { status?: unknown; error?: unknown };
  if (candidate.status !== 'error') return undefined;
  if (!candidate.error || typeof candidate.error !== 'object') return undefined;
  const error = candidate.error as HealthChecks;
  return Object.keys(error).length > 0 ? error : undefined;
}

function isFastifyLevelError(exception: unknown): exception is FastifyError {
  if (!exception || typeof exception !== 'object' || exception instanceof HttpException) {
    return false;
  }
  const candidate = exception as Record<string, unknown>;
  if (typeof candidate['code'] === 'string' && candidate['code'].startsWith('FST_')) return true;

  // Only accept an RFC 9457-like object here. Treating every object with a numeric `status` as a
  // client error can turn a driver/library exception into a 4xx and expose its raw message.
  return (
    typeof candidate['status'] === 'number' &&
    candidate['status'] >= 400 &&
    candidate['status'] < 600 &&
    typeof candidate['title'] === 'string' &&
    typeof candidate['type'] === 'string'
  );
}
