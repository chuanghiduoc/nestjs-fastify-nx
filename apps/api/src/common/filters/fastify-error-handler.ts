import { HttpStatus, Logger } from '@nestjs/common';
import * as Sentry from '@sentry/nestjs';
import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { ERROR_CODES } from '@nestjs-fastify-nx/contracts';
import { sanitizeUrlForLogging } from '@nestjs-fastify-nx/shared';
import { GRAPHQL_PATH } from '../http/global-prefix';
import { ensureRequestIds, sanitizeClientId, type RequestIdCarrier } from '../logging/request-id';
import {
  buildProblemDetails,
  sendProblem,
  statusCode,
  statusTitle,
  PROBLEM_CONTENT_TYPE,
  type ProblemDetailsBody,
} from './problem-details.helper';

const FASTIFY_CODE_TO_ERROR_CODE: Record<string, string> = {
  FST_ERR_CTP_INVALID_JSON_BODY: ERROR_CODES.BAD_REQUEST,
  FST_ERR_CTP_EMPTY_JSON_BODY: ERROR_CODES.BAD_REQUEST,
  FST_ERR_CTP_INVALID_MEDIA_TYPE: ERROR_CODES.UNSUPPORTED_MEDIA_TYPE,
  FST_ERR_CTP_INVALID_CONTENT_LENGTH: ERROR_CODES.BAD_REQUEST,
  FST_ERR_CTP_BODY_TOO_LARGE: ERROR_CODES.PAYLOAD_TOO_LARGE,
  FST_ERR_VALIDATION: ERROR_CODES.VALIDATION_FAILED,
};

const logger = new Logger('FastifyErrorHandler');

interface FailedReply {
  readonly status: number;
  readonly url: string;
  readonly requestId: string;
  readonly correlationId: string;
}

export function applyFastifyProblemDetailsHook(fastify: FastifyInstance): void {
  fastify.addHook('onSend', (request, reply, payload, done) => {
    const ids = stampRequestIds(request, reply);

    if (reply.statusCode < 400) {
      done();
      return;
    }

    const source = parseSerializedError(payload);

    // Only a body Mercurius actually shaped may skip normalization. Anything else raised on the
    // GraphQL route is library or parser output and still needs the 5xx masking below.
    if (request.routeOptions?.url === GRAPHQL_PATH && isGraphqlErrorEnvelope(source)) {
      done();
      return;
    }

    const failure: FailedReply = { status: reply.statusCode, url: request.url, ...ids };
    reply.header('content-type', PROBLEM_CONTENT_TYPE);
    const body =
      isProblemDetailsShape(source) && source.status === failure.status
        ? normalizeProblemDocument(source, failure)
        : normalizeUnshapedError(source, failure);
    done(null, JSON.stringify(body));
  });
}

export function answerFrameworkError(
  error: FastifyError,
  request: FastifyRequest,
  reply: FastifyReply,
): void {
  void sendProblem(request, reply, { status: resolveFastifyStatus(error) });
}

function stampRequestIds(
  request: FastifyRequest,
  reply: FastifyReply,
): Pick<FailedReply, 'requestId' | 'correlationId'> {
  // Prefer what is already on the request, then what an earlier layer buffered onto the reply,
  // and only mint a fresh pair as a last resort — ensureRequestIds enforces the resolve-once rule.
  const raw = request.raw as RequestIdCarrier;
  raw.requestId ??= sanitizeClientId(reply.getHeader('x-request-id'));
  raw.correlationId ??= sanitizeClientId(reply.getHeader('x-correlation-id'));
  const { requestId, correlationId } = ensureRequestIds(raw, request.headers);
  if (!reply.getHeader('x-request-id')) reply.header('x-request-id', requestId);
  if (!reply.getHeader('x-correlation-id')) reply.header('x-correlation-id', correlationId);
  return { requestId, correlationId };
}

function normalizeProblemDocument(
  source: ProblemDetailsLike,
  { status, url, requestId }: FailedReply,
): ProblemDetailsBody & { retryAfter?: number } {
  const instance = sanitizeUrlForLogging(
    typeof source.instance === 'string' ? source.instance : url,
  );
  if (status >= 500) {
    const title = statusTitle(status);
    return buildProblemDetails({
      status,
      title,
      detail: title,
      code: statusCode(status),
      instance,
      requestId,
      checks: source.checks && typeof source.checks === 'object' ? source.checks : undefined,
    });
  }

  const problem = buildProblemDetails({
    status,
    title: source.title,
    detail: source.detail,
    code: typeof source.code === 'string' ? source.code : statusCode(status),
    instance,
    requestId,
    errors: Array.isArray(source.errors) ? source.errors : undefined,
  });
  return typeof source.retryAfter === 'number'
    ? { ...problem, retryAfter: source.retryAfter }
    : problem;
}

function normalizeUnshapedError(
  source: Record<string, unknown> | undefined,
  { status, url, requestId, correlationId }: FailedReply,
): ProblemDetailsBody {
  const safeUrl = sanitizeUrlForLogging(url);
  const title = firstText(source?.['title'], source?.['error']) ?? statusTitle(status);
  const rawDetail = firstText(source?.['detail'], source?.['message']) ?? title;
  // Unshaped Fastify 4xx errors are library/parser output, not an allowlisted application
  // Problem Details body. Do not reflect their free-form message either.
  const detailIsPublic = status < 500 && firstText(source?.['type']) !== undefined;

  if (status >= 500) {
    const error = Object.assign(new Error(rawDetail), { response: source });
    logger.error({ err: error, url: safeUrl }, 'Unnormalized Fastify 5xx response');
    Sentry.captureException(error, { tags: { requestId, correlationId } });
  }

  return buildProblemDetails({
    status,
    title,
    detail: detailIsPublic ? rawDetail : title,
    code: unshapedErrorCode(source, status),
    instance: safeUrl,
    requestId,
  });
}

function unshapedErrorCode(source: Record<string, unknown> | undefined, status: number): string {
  const rawCode = typeof source?.['code'] === 'string' ? source['code'] : undefined;
  if (status < 500 && rawCode && !rawCode.startsWith('FST_')) return rawCode;
  return resolveFastifyCode({ code: rawCode, statusCode: status } as FastifyError, status);
}

function firstText(...candidates: unknown[]): string | undefined {
  return candidates.find(
    (candidate): candidate is string => typeof candidate === 'string' && candidate !== '',
  );
}

function isGraphqlErrorEnvelope(source: Record<string, unknown> | undefined): boolean {
  return Array.isArray(source?.['errors']);
}

function parseSerializedError(payload: unknown): Record<string, unknown> | undefined {
  const serialized = Buffer.isBuffer(payload) ? payload.toString('utf8') : payload;
  if (typeof serialized !== 'string' || !serialized) return undefined;
  try {
    const parsed: unknown = JSON.parse(serialized);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

interface ProblemDetailsLike {
  status: number;
  title: string;
  type: string;
  detail?: string;
  code?: string;
  instance?: string;
  errors?: Parameters<typeof buildProblemDetails>[0]['errors'];
  checks?: Parameters<typeof buildProblemDetails>[0]['checks'];
  retryAfter?: number;
}

function isProblemDetailsShape(error: unknown): error is ProblemDetailsLike {
  if (!error || typeof error !== 'object') return false;
  const e = error as Record<string, unknown>;
  return (
    typeof e['status'] === 'number' &&
    e['status'] >= 400 &&
    e['status'] < 600 &&
    typeof e['title'] === 'string' &&
    typeof e['type'] === 'string'
  );
}

export function resolveFastifyStatus(error: FastifyError): number {
  // Check both `status` (RFC 9457 / rate-limit shape) and `statusCode` (Fastify/Nest) to avoid masking 429 as 500.
  const candidates = [error.statusCode, (error as unknown as { status?: number }).status];
  for (const c of candidates) {
    if (typeof c === 'number' && c >= 400 && c < 600) return c;
  }
  if (error.code && FASTIFY_CODE_TO_ERROR_CODE[error.code]) {
    if (error.code === 'FST_ERR_CTP_BODY_TOO_LARGE') return HttpStatus.PAYLOAD_TOO_LARGE;
    if (error.code === 'FST_ERR_CTP_INVALID_MEDIA_TYPE') return HttpStatus.UNSUPPORTED_MEDIA_TYPE;
    // Malformed JSON body, empty body, bad content-length, and schema-validation failures are all 400.
    return HttpStatus.BAD_REQUEST;
  }
  return HttpStatus.INTERNAL_SERVER_ERROR;
}

export function resolveFastifyCode(error: FastifyError, status: number): string {
  if (error.code && FASTIFY_CODE_TO_ERROR_CODE[error.code]) {
    return FASTIFY_CODE_TO_ERROR_CODE[error.code];
  }
  return statusCode(status);
}
