import { HttpStatus } from '@nestjs/common';
import type { Logger } from 'nestjs-pino';
import * as Sentry from '@sentry/nestjs';
import { toNodeHandler } from 'better-auth/node';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { BetterAuthInstance } from '@nestjs-fastify-nx/infra/auth';
import { ERROR_CODES, type ValidationErrorItemDto } from '@nestjs-fastify-nx/contracts';
import { sanitizeUrlForLogging } from '@nestjs-fastify-nx/shared';
import { ensureRequestIds } from '../logging/request-id';
import { flushBufferedReplyHeaders } from '../http/flush-reply-headers';
import { findNulCharacterError } from '../pipes';
import { buildProblemDetails, sendProblem } from '../filters/problem-details.helper';
import { maskBetterAuthServerResponse } from '../filters/better-auth-response';
import { RETRY_AFTER_AUTH_UNAVAILABLE_SECONDS } from './auth-rate-limits';
import type { AuthAttemptSettler } from './auth-rate-limits';
import type { KnownDevices } from './known-devices';
import { findTextLengthErrors } from './auth-text-lengths';
import { findMemberListErrors } from './member-list-query';
import { findMalformedIdErrors } from './organization-request-ids';

const ORGANIZATION_ROUTES = '/api/auth/organization/';
const MEMBER_LIST_ROUTE = `${ORGANIZATION_ROUTES}list-members`;
const SAFE_METHODS = new Set(['GET', 'HEAD']);
const UNKNOWN_OUTCOME_DETAIL =
  'The server did not finish in time and the request can still complete. Read the current state before you send it again.';

export interface BetterAuthRouteHandlerOptions {
  // reply.hijack() detaches the request from Fastify, so neither the Nest TimeoutInterceptor nor any
  // Fastify timeout bounds this handler. Watchdog it so a Better Auth handler that hangs without
  // throwing (e.g. an OAuth token exchange stuck on an unresponsive upstream) can't pin a connection
  // open forever. 0 (timeout disabled) skips the watchdog.
  readonly timeoutMs: number;
  readonly logger: Logger;
  readonly settleAuthAttempt: AuthAttemptSettler;
  readonly knownDevices: KnownDevices;
}

export type BetterAuthRouteHandler = (req: FastifyRequest, reply: FastifyReply) => Promise<void>;

export function createBetterAuthRouteHandler(
  auth: BetterAuthInstance,
  options: BetterAuthRouteHandlerOptions,
): BetterAuthRouteHandler {
  const { timeoutMs, logger, settleAuthAttempt, knownDevices } = options;

  return async (req, reply) => {
    const refusal = refuseInvalidInput(req, reply);
    if (refusal) {
      await refusal;
      return;
    }

    // Establish the IDs before hijacking the response lifecycle. ensureRequestIds reuses whatever
    // Nest's CLS middleware already stamped for this request, so the hijacked response and the log
    // lines around it never disagree.
    const { requestId, correlationId } = ensureRequestIds(req.raw, req.headers);
    reply.header('x-request-id', requestId);
    reply.header('x-correlation-id', correlationId);
    replaceForwardedAddress(req);
    knownDevices.hideFromAuth(req);

    // Propagate Fastify's parsed body to req.raw so Better Auth's toNodeHandler can read it.
    if (req.body !== undefined && (req.raw as unknown as { body?: unknown }).body === undefined) {
      (req.raw as unknown as { body: unknown }).body = req.body;
    }

    // Preserve headers buffered by @fastify/cors (Access-Control-*) and the x-request-id/-correlation
    // headers above across the hijack — Better Auth writes straight to reply.raw and drops whatever is
    // still buffered. Shared with the e2e test app so the regression test exercises this exact path.
    flushBufferedReplyHeaders(reply);
    reply.hijack();

    // Better Auth can resolve an APIError as a 5xx Response instead of throwing. Wrap its Fetch
    // handler before the Node adapter writes anything so that path is masked too.
    const betterAuthHandler = toNodeHandler(async (request) => {
      const response = maskBetterAuthServerResponse(await auth.handler(request), {
        instance: sanitizeUrlForLogging(req.url),
        requestId,
        correlationId,
      });
      await knownDevices.remember(request, response);
      return response;
    });
    const failure = { requestId, correlationId, url: sanitizeUrlForLogging(req.url) };

    try {
      await raceWithWatchdog(betterAuthHandler(req.raw, reply.raw), timeoutMs, (late) =>
        reportLateFailure(late, { timeoutMs, failure, logger }),
      );
      await settleAuthAttempt(req.raw, reply.raw.statusCode);
    } catch (err) {
      // After hijack(), Fastify's error handler won't run — close manually to prevent slowloris hang.
      Sentry.captureException(err, { tags: { requestId, correlationId } });
      const timedOut = err instanceof HandlerTimeoutError;
      logger.error(
        { err, ...failure },
        timedOut ? 'Better Auth handler timed out' : 'Better Auth handler threw unexpectedly',
      );
      closeFailedResponse(req, reply, timedOut ? handlerTimeout(req.method) : HANDLER_FAILURE);
    }
  };
}

function replaceForwardedAddress(req: FastifyRequest): void {
  req.raw.headers['x-forwarded-for'] = req.ip;
}

function findInputErrors({ url, query, body }: FastifyRequest): ValidationErrorItemDto[] {
  const nulCharacterError = findNulCharacterError(query) ?? findNulCharacterError(body);
  if (nulCharacterError) return [nulCharacterError];
  const lengthErrors = findTextLengthErrors(body);
  if (lengthErrors.length > 0) return lengthErrors;
  if (!url.startsWith(ORGANIZATION_ROUTES)) return [];
  const idErrors = [query, body].flatMap(findMalformedIdErrors);
  return url.startsWith(MEMBER_LIST_ROUTE)
    ? [...idErrors, ...findMemberListErrors(query)]
    : idErrors;
}

function refuseInvalidInput(req: FastifyRequest, reply: FastifyReply): FastifyReply | undefined {
  const errors = findInputErrors(req);
  if (errors.length === 0) return undefined;
  return sendProblem(req, reply, {
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    code: ERROR_CODES.VALIDATION_FAILED,
    extra: { errors },
  });
}

class HandlerTimeoutError extends Error {
  constructor() {
    super('BETTER_AUTH_HANDLER_TIMEOUT');
  }
}

interface LateFailureContext {
  readonly timeoutMs: number;
  readonly failure: { requestId: string; correlationId: string; url: string | undefined };
  readonly logger: Logger;
}

// The real failure only surfaces here (after the watchdog already sent 503), so report it to
// Sentry too — otherwise a genuine hung-then-failed handler would be invisible beyond a warn.
function reportLateFailure(
  late: unknown,
  { timeoutMs, failure, logger }: LateFailureContext,
): void {
  const { requestId, correlationId } = failure;
  if (isResponseAlreadySent(late)) {
    logger.warn(
      { err: late, ...failure },
      `Better Auth handler finished after the ${timeoutMs}ms watchdog fired`,
    );
    return;
  }
  Sentry.captureException(late, { tags: { requestId, correlationId } });
  logger.warn(
    { err: late, ...failure },
    `Better Auth handler rejected after the ${timeoutMs}ms watchdog fired`,
  );
}

function isResponseAlreadySent(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === 'ERR_HTTP_HEADERS_SENT';
}

async function raceWithWatchdog(
  handler: Promise<void>,
  timeoutMs: number,
  onLateFailure: (err: unknown) => void,
): Promise<void> {
  if (timeoutMs <= 0) return handler;

  let timedOut = false;
  let timer: NodeJS.Timeout | undefined;
  // Node can't cancel the handler; if it settles AFTER the watchdog already responded, swallow the
  // result/error here so it never surfaces as an unhandled rejection.
  handler.catch((late: unknown) => {
    if (timedOut) onLateFailure(late);
  });
  const watchdog = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      reject(new HandlerTimeoutError());
    }, timeoutMs);
    timer.unref();
  });

  try {
    await Promise.race([handler, watchdog]);
  } finally {
    clearTimeout(timer);
  }
}

interface FailedResponse {
  readonly status: HttpStatus;
  readonly title: string;
  readonly code: string;
  readonly detail?: string;
  readonly headers?: Record<string, string>;
}

const HANDLER_FAILURE: FailedResponse = {
  status: HttpStatus.INTERNAL_SERVER_ERROR,
  title: 'Internal Server Error',
  code: ERROR_CODES.INTERNAL_SERVER_ERROR,
};

function handlerTimeout(method: string): FailedResponse {
  const base = {
    status: HttpStatus.SERVICE_UNAVAILABLE,
    title: 'Service Unavailable',
    code: ERROR_CODES.SERVICE_UNAVAILABLE,
  };
  return SAFE_METHODS.has(method)
    ? { ...base, headers: { 'Retry-After': String(RETRY_AFTER_AUTH_UNAVAILABLE_SECONDS) } }
    : { ...base, detail: UNKNOWN_OUTCOME_DETAIL };
}

function closeFailedResponse(
  req: FastifyRequest,
  reply: FastifyReply,
  { headers, ...problem }: FailedResponse,
): void {
  if (reply.raw.headersSent) {
    // The delegated handler may have started a response before throwing. It is too late to
    // replace the status/body, but ending the stream avoids leaving a half-open connection.
    if (!reply.raw.writableEnded) reply.raw.end();
    return;
  }

  const { requestId, correlationId } = ensureRequestIds(req.raw, req.headers);
  const body = JSON.stringify(
    buildProblemDetails({ ...problem, instance: sanitizeUrlForLogging(req.url), requestId }),
  );
  reply.raw.writeHead(problem.status, {
    'Content-Type': 'application/problem+json',
    'Content-Length': Buffer.byteLength(body),
    'X-Request-Id': requestId,
    'X-Correlation-Id': correlationId,
    ...headers,
  });
  reply.raw.end(body);
}
