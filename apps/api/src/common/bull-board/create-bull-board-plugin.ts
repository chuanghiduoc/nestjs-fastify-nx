import { HttpStatus, Logger } from '@nestjs/common';
import * as Sentry from '@sentry/nestjs';
import { createBullBoard } from '@bull-board/api';
import { BullMQAdapter } from '@bull-board/api/bullMQAdapter';
import { FastifyAdapter } from '@bull-board/fastify';
import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import { timingSafeEqual } from 'node:crypto';
import {
  closeQueueQuietly,
  dlqNameFor,
  QUEUE_COMMAND_OPTIONS,
  QUEUE_PRODUCER_OPTIONS,
} from '@nestjs-fastify-nx/infra/redis';
import { ERROR_CODES } from '@nestjs-fastify-nx/contracts';
import {
  QUEUE_NAMES,
  redactSecretEmailBody,
  sanitizeUrlForLogging,
} from '@nestjs-fastify-nx/shared';
import { clientNetworkKey } from '../auth-http/client-network';
import {
  redisFixedWindowCharge,
  redisFixedWindowPeek,
  type FixedWindowAdmission,
} from '../rate-limit/redis-fixed-window';
import {
  buildProblemDetails,
  sendProblem,
  statusTitle,
  type ProblemDetailsBody,
} from '../filters/problem-details.helper';
import { resolveFastifyCode, resolveFastifyStatus } from '../filters/fastify-error-handler';

// Budget for FAILED Basic-Auth attempts only — the dashboard polls its queue API every few seconds
// and pulls a dozen static assets per page load, so charging authenticated traffic would lock the
// operator out within seconds while leaving credential guessing untouched.
const BULL_BOARD_AUTH_FAILURE_MAX = 10;
const BULL_BOARD_AUTH_FAILURE_WINDOW_MS = 60_000;
const AUTH_FAILURE_KEY_PREFIX = 'bull-board:auth-fail:';

const logger = new Logger('BullBoard');

export interface BullBoardOptions {
  user: string;
  password: string;
  basePath: string;
  redisHost: string;
  redisPort: number;
  redisPassword?: string;
  queuePrefix: string;
  // Shared rate-limit Redis (db 4) — an in-memory counter would multiply the brute-force ceiling
  // by the replica count.
  redis: Redis;
}

interface BasicCredentials {
  user: string;
  password: string;
}

// `@bull-board/fastify` installs its own `setErrorHandler` inside the scope it owns, so the Nest
// exception filter never sees a failure raised there. Its default handler collapses everything to
// `error.statusCode || 500`, which turns an RFC 9457 error (carrying `status`, not `statusCode`)
// into a 500.
export function createProblemDetailsErrorHandler(): (error: unknown) => {
  status: number;
  body: ProblemDetailsBody;
} {
  return (error: unknown) => {
    const candidate = (error ?? {}) as FastifyError & { title?: unknown; detail?: unknown };
    const status = resolveFastifyStatus(candidate);
    const isServerError = status >= HttpStatus.INTERNAL_SERVER_ERROR;
    const title =
      typeof candidate.title === 'string' && candidate.title
        ? candidate.title
        : statusTitle(status);
    const rawDetail =
      [candidate.detail, candidate.message].find((text) => typeof text === 'string') ?? title;

    if (isServerError) {
      // The root onSend normalizer passes a well-formed Problem Details body straight through, so
      // without this the 5xx would leave no trace in logs or Sentry.
      logger.error({ err: error, status }, 'Bull Board request failed');
      Sentry.captureException(error, { tags: { service: 'bull-board' } });
    }

    return {
      status,
      body: buildProblemDetails({
        status,
        title,
        // A 5xx message can carry driver/library internals — mask it the same way the global filter does.
        detail: isServerError ? title : rawDetail,
        code:
          status < HttpStatus.INTERNAL_SERVER_ERROR &&
          typeof candidate.code === 'string' &&
          !candidate.code.startsWith('FST_')
            ? candidate.code
            : resolveFastifyCode(candidate, status),
      }),
    };
  };
}

// The scheme is case-insensitive per RFC 9110 §11.1, matching extractBearerToken — a client sending
// `basic ` is the same caller as one sending `Basic `, and rejecting it would 401 a valid operator.
const BASIC_SCHEME = 'basic ';

export function parseBasicAuth(header: unknown): BasicCredentials | undefined {
  if (
    typeof header !== 'string' ||
    header.slice(0, BASIC_SCHEME.length).toLowerCase() !== BASIC_SCHEME
  ) {
    return undefined;
  }
  const decoded = Buffer.from(header.slice(BASIC_SCHEME.length), 'base64').toString();
  const colonIdx = decoded.indexOf(':');
  return colonIdx === -1
    ? { user: decoded, password: '' }
    : { user: decoded.slice(0, colonIdx), password: decoded.slice(colonIdx + 1) };
}

// Constant-time compare — `===` leaks timing info via early exit.
function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) {
    // Dummy compare against attacker-controlled buffer — work factor scales with their input length,
    // which they already know; using bufB here would leak the secret length via response time.
    timingSafeEqual(bufA, bufA);
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

const AUTH_FAILURE_BUDGET = {
  windowMs: BULL_BOARD_AUTH_FAILURE_WINDOW_MS,
  max: BULL_BOARD_AUTH_FAILURE_MAX,
};

function authFailureKey(ip: string): string {
  return `${AUTH_FAILURE_KEY_PREFIX}${clientNetworkKey(ip)}`;
}

export function admitAuthenticatedAttempt(redis: Redis, ip: string): Promise<FixedWindowAdmission> {
  return redisFixedWindowPeek(redis, authFailureKey(ip), AUTH_FAILURE_BUDGET);
}

export function admitFailedAttempt(redis: Redis, ip: string): Promise<FixedWindowAdmission> {
  return redisFixedWindowCharge(redis, authFailureKey(ip), AUTH_FAILURE_BUDGET);
}

function holdsOperatorCredentials(request: FastifyRequest, opts: BullBoardOptions): boolean {
  const credentials = parseBasicAuth(request.headers['authorization']);
  if (!credentials) return false;
  // Both checks must run regardless of first result to stay constant-time.
  const userOk = safeEqual(credentials.user, opts.user);
  const passOk = safeEqual(credentials.password, opts.password);
  return userOk && passOk;
}

function createAccessHook(opts: BullBoardOptions) {
  return async function requireOperator(request: FastifyRequest, reply: FastifyReply) {
    const authenticated = holdsOperatorCredentials(request, opts);
    const admit = authenticated ? admitAuthenticatedAttempt : admitFailedAttempt;

    let admission: FixedWindowAdmission;
    try {
      admission = await admit(opts.redis, request.ip);
    } catch (err) {
      // Fail closed: without a counter there is no ceiling on credential guessing, and on an admin
      // surface that ceiling outweighs availability — unlike the public auth routes, where failing
      // closed would deny every legitimate sign-in too.
      logger.error(
        { err, url: sanitizeUrlForLogging(request.url) },
        'Bull Board auth throttle store unavailable',
      );
      return sendProblem(request, reply, {
        status: HttpStatus.SERVICE_UNAVAILABLE,
        detail: 'Bull Board is temporarily unavailable. Retry shortly.',
        code: ERROR_CODES.SERVICE_UNAVAILABLE,
        headers: { 'retry-after': '5' },
      });
    }

    if (admission.blocked) {
      const retryAfter = Math.max(1, Math.ceil(admission.ttlMs / 1000));
      return sendProblem(request, reply, {
        status: HttpStatus.TOO_MANY_REQUESTS,
        detail: `Too many failed sign-in attempts. Try again in ${retryAfter} seconds.`,
        code: ERROR_CODES.RATE_LIMITED,
        headers: { 'retry-after': String(retryAfter) },
      });
    }
    if (authenticated) return;

    return sendProblem(request, reply, {
      status: HttpStatus.UNAUTHORIZED,
      detail: 'Valid Basic Auth credentials are required to access Bull Board.',
      code: ERROR_CODES.UNAUTHORIZED,
      headers: { 'WWW-Authenticate': 'Basic realm="Bull Board"' },
    });
  };
}

function createQueues(opts: BullBoardOptions): Queue[] {
  const queueNames = Object.values(QUEUE_NAMES).flatMap((name) => [name, dlqNameFor(name)]);
  return queueNames.map(
    (name) =>
      new Queue(name, {
        ...QUEUE_PRODUCER_OPTIONS,
        connection: {
          ...QUEUE_COMMAND_OPTIONS,
          host: opts.redisHost,
          port: opts.redisPort,
          password: opts.redisPassword,
        },
        prefix: opts.queuePrefix,
      }),
  );
}

function createQueueView(queue: Queue): BullMQAdapter {
  const view = new BullMQAdapter(queue);
  view.setFormatter('data', redactSecretEmailBody);
  return view;
}

export function createBullBoardPlugin(opts: BullBoardOptions) {
  return async function bullBoardPlugin(fastify: FastifyInstance) {
    const serverAdapter = new FastifyAdapter();
    serverAdapter.setBasePath(opts.basePath);

    const rawQueues = createQueues(opts);
    const queues = rawQueues.map((queue) => createQueueView(queue));

    createBullBoard({ queues, serverAdapter });
    // Must run after createBullBoard — it installs the library default handler unconditionally.
    // The cast covers a library type narrower than its own contract: `HTTPStatus` omits the statuses
    // this surface emits (401/429/503) while the adapter only does `reply.status(status || 500)`.
    serverAdapter.setErrorHandler(
      createProblemDetailsErrorHandler() as Parameters<typeof serverAdapter.setErrorHandler>[0],
    );

    fastify.addHook('onClose', async () => {
      await Promise.all(rawQueues.map((queue) => closeQueueQuietly(queue)));
    });

    // Throttling belongs in this instance-level hook, not in a route-scoped rate-limit plugin:
    // Fastify runs instance hooks before route hooks, so a plugin would only see requests this hook
    // already let through — throttling authenticated operators and never the guesser. Replies are
    // sent, not thrown, so the shape never depends on which error handler owns the enclosing scope.
    fastify.addHook('onRequest', createAccessHook(opts));

    await fastify.register(serverAdapter.registerPlugin(), {
      prefix: opts.basePath,
      logLevel: 'silent',
    });
  };
}
