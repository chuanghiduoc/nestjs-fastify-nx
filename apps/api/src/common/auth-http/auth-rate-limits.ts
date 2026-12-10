import { createHash } from 'node:crypto';
import { HttpStatus } from '@nestjs/common';
import type { Logger } from 'nestjs-pino';
import fastifyRateLimit from '@fastify/rate-limit';
import type { FastifyInstance, FastifyRequest, RouteShorthandOptions } from 'fastify';
import type { IncomingMessage } from 'node:http';
import type Redis from 'ioredis';
import { ERROR_CODES } from '@nestjs-fastify-nx/contracts';
import { sanitizeUrlForLogging } from '@nestjs-fastify-nx/shared';
import { redisFixedWindowIncr, redisFixedWindowRefund } from '../rate-limit/redis-fixed-window';
import type { FixedWindowState } from '../rate-limit/redis-fixed-window';
import { clientNetworkKey } from './client-network';
import { ensureRequestIds } from '../logging/request-id';
import { buildProblemDetails, sendProblem } from '../filters/problem-details.helper';

export const STRICT_AUTH_PATHS = new Set([
  '/api/auth/sign-in/email',
  '/api/auth/sign-up/email',
  '/api/auth/request-password-reset',
  '/api/auth/reset-password',
  '/api/auth/send-verification-email',
]);

export const STRICT_RATE_LIMITED_AUTH_PATHS = new Set([
  ...STRICT_AUTH_PATHS,
  '/api/auth/change-password',
  '/api/auth/change-email',
]);

export const RETRY_AFTER_AUTH_UNAVAILABLE_SECONDS = 5;

const AUTH_PREFIX = '/api/auth/';
const SIGN_IN_PATH = '/api/auth/sign-in/email';

const keyByClientNetwork = (req: FastifyRequest): string => clientNetworkKey(req.ip);

function isCanonicalPath(url: string): boolean {
  const path = url.split('?', 1)[0];
  try {
    return new URL(path, 'http://localhost').pathname === path;
  } catch {
    return false;
  }
}

const FORWARDED_PROTOCOLS = /^https?(\s*,\s*https?)*$/i;
const HTTP_DEFAULT_PORT_SUFFIX = ':80';

function isPlainHost(host: string): boolean {
  try {
    const parsedHost = new URL(`http://${host}`).host;
    const requested = host.toLowerCase();
    return parsedHost === requested || `${parsedHost}${HTTP_DEFAULT_PORT_SUFFIX}` === requested;
  } catch {
    return false;
  }
}

function describesItsOriginPlainly(req: FastifyRequest): boolean {
  const { host } = req.headers;
  const protocol = req.headers['x-forwarded-proto'];
  if (host !== undefined && !isPlainHost(host)) return false;
  return protocol === undefined || FORWARDED_PROTOCOLS.test(String(protocol));
}

function accountBucketKey(route: string, email: string): string {
  const account = createHash('sha256').update(email).digest('hex');
  return `auth:account:${route.slice(AUTH_PREFIX.length)}:${account}`;
}

export type AuthAttemptSettler = (req: IncomingMessage, statusCode: number) => Promise<void>;

export interface AuthRateLimitConfig {
  readonly authRateLimitMax: number;
  readonly authIpRateLimitMax: number;
  readonly authRateLimitWindowMs: number;
  readonly authRateLimitFailOpen: boolean;
  readonly authSessionRateLimitMax: number;
  readonly authSessionRateLimitWindowMs: number;
}

export interface AuthRouteConfigs {
  readonly strictAuthRouteConfig: RouteShorthandOptions;
  readonly looseAuthRouteConfig: RouteShorthandOptions;
  readonly settleAuthAttempt: AuthAttemptSettler;
}

// Must register before betterAuthHandler — reply.hijack() bypasses NestJS ThrottlerGuard.
export async function registerAuthRateLimits(
  fastify: FastifyInstance,
  redis: Redis,
  config: AuthRateLimitConfig,
  logger: Logger,
): Promise<AuthRouteConfigs> {
  const {
    authRateLimitMax,
    authIpRateLimitMax,
    authRateLimitWindowMs,
    authRateLimitFailOpen,
    authSessionRateLimitMax,
    authSessionRateLimitWindowMs,
  } = config;

  await fastify.register(fastifyRateLimit, {
    global: false,
    redis,
    // Fail open on a store error instead of letting @fastify/rate-limit rethrow it as a 500 — a
    // transient Redis reconnect would otherwise 500 every /api/auth/* call. The account bucket below
    // still guards credential paths.
    skipOnError: true,
    hook: 'onRequest',
    max: authRateLimitMax,
    timeWindow: authRateLimitWindowMs,
    keyGenerator: keyByClientNetwork,
    errorResponseBuilder: (req, context) => {
      // Reuse the id already on req.raw so the global exception filter echoes the SAME id on the
      // x-request-id header (rate-limit throws this body into setErrorHandler).
      const { requestId } = ensureRequestIds(req.raw, req.headers);
      return {
        // Shared helper so a rate-limit 429 matches a ThrottlerGuard 429 byte for byte.
        ...buildProblemDetails({
          status: HttpStatus.TOO_MANY_REQUESTS,
          title: 'Too Many Requests',
          detail: `Rate limit exceeded. Try again in ${Math.ceil(context.ttl / 1000)} seconds.`,
          code: ERROR_CODES.RATE_LIMITED,
          instance: sanitizeUrlForLogging(req.url),
          requestId,
        }),
        retryAfter: Math.ceil(context.ttl / 1000),
      };
    },
    addHeaders: {
      'x-ratelimit-limit': true,
      'x-ratelimit-remaining': true,
      'x-ratelimit-reset': true,
      'retry-after': true,
    },
  });

  // A second, account-wide bucket complements the per-IP route bucket. Without both, attackers
  // can spray many accounts from one IP or distribute guesses for one account across many IPs.
  // This bucket keys on the request's email, so it only augments credential paths that carry one
  // (sign-in, sign-up, request-password-reset). reset-password submits only { token, newPassword }
  // and is covered by the per-IP bucket alone — its token is unguessable, so that is sufficient.
  const signInAttempts = new WeakMap<IncomingMessage, { key: string; charged: FixedWindowState }>();

  fastify.addHook('onRequest', async (req, reply) => {
    if (!req.routeOptions.url?.startsWith(AUTH_PREFIX)) return;
    if (!describesItsOriginPlainly(req)) {
      return sendProblem(req, reply, { status: HttpStatus.BAD_REQUEST });
    }
    if (req.url.startsWith(AUTH_PREFIX) && isCanonicalPath(req.url)) return;
    return sendProblem(req, reply, { status: HttpStatus.NOT_FOUND });
  });

  fastify.addHook('preHandler', async (req, reply) => {
    // Match on the ROUTE Fastify resolved, not the raw URL: find-my-way percent-decodes before
    // routing, so a raw-string check on req.url (`/sign-in/%65mail`) would miss a request that
    // actually hit the strict credential route and let it skip the account-wide limiter.
    const matchedRoute = req.routeOptions?.url;
    if (!matchedRoute || !STRICT_AUTH_PATHS.has(matchedRoute)) return;
    const body = req.body as Record<string, unknown> | undefined;
    const rawEmail = body?.['email'];
    if (rawEmail !== undefined && typeof rawEmail !== 'string') {
      return sendProblem(req, reply, { status: HttpStatus.BAD_REQUEST });
    }
    const email = rawEmail?.trim().toLowerCase();
    if (!email) return;

    try {
      const key = accountBucketKey(matchedRoute, email);
      const charged = await redisFixedWindowIncr(redis, key, authRateLimitWindowMs);
      const { count, ttlMs } = charged;
      if (count <= authRateLimitMax) {
        if (matchedRoute === SIGN_IN_PATH) signInAttempts.set(req.raw, { key, charged });
        return;
      }

      const retryAfter = Math.max(1, Math.ceil(ttlMs / 1000));
      return sendProblem(req, reply, {
        status: HttpStatus.TOO_MANY_REQUESTS,
        detail: `Rate limit exceeded. Try again in ${retryAfter} seconds.`,
        headers: {
          'retry-after': String(retryAfter),
          'x-ratelimit-limit': String(authRateLimitMax),
          'x-ratelimit-remaining': '0',
          'x-ratelimit-reset': String(retryAfter),
        },
        extra: { retryAfter },
      });
    } catch (err) {
      if (authRateLimitFailOpen) {
        logger.warn({ err }, 'Account rate-limit Redis error (fail-open)');
        return;
      }

      logger.error({ err }, 'Account rate-limit Redis error (fail-closed)');
      return sendProblem(req, reply, {
        status: HttpStatus.SERVICE_UNAVAILABLE,
        detail: 'Authentication is temporarily unavailable. Retry shortly.',
        headers: { 'retry-after': String(RETRY_AFTER_AUTH_UNAVAILABLE_SECONDS) },
      });
    }
  });

  const strictAuthRouteConfig: RouteShorthandOptions = {
    config: {
      rateLimit: {
        max: authIpRateLimitMax,
        timeWindow: authRateLimitWindowMs,
        keyGenerator: keyByClientNetwork,
      },
    },
  };
  const looseAuthRouteConfig: RouteShorthandOptions = {
    config: {
      rateLimit: {
        max: authSessionRateLimitMax,
        timeWindow: authSessionRateLimitWindowMs,
        keyGenerator: keyByClientNetwork,
      },
    },
  };

  const settleAuthAttempt: AuthAttemptSettler = async (req, statusCode) => {
    const attempt = signInAttempts.get(req);
    if (!attempt || statusCode !== HttpStatus.OK) return;
    try {
      await redisFixedWindowRefund(redis, attempt.key, attempt.charged);
    } catch (err) {
      logger.warn({ err }, 'Account rate-limit refund failed');
    }
  };

  return { strictAuthRouteConfig, looseAuthRouteConfig, settleAuthAttempt };
}
