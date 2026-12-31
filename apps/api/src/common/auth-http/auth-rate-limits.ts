import { createHash } from 'node:crypto';
import { HttpStatus } from '@nestjs/common';
import type { Logger } from 'nestjs-pino';
import fastifyRateLimit, {
  type RateLimitOptions,
  type RateLimitPluginOptions,
} from '@fastify/rate-limit';
import type { FastifyInstance, FastifyReply, FastifyRequest, RouteShorthandOptions } from 'fastify';
import type { IncomingMessage } from 'node:http';
import type Redis from 'ioredis';
import { ERROR_CODES } from '@nestjs-fastify-nx/contracts';
import { sanitizeUrlForLogging } from '@nestjs-fastify-nx/shared';
import { redisFixedWindowIncr } from '../rate-limit/redis-fixed-window';
import { clientNetworkKey } from './client-network';
import { normalizeEmail, type KnownDevices } from './known-devices';
import { ensureRequestIds } from '../logging/request-id';
import {
  buildProblemDetails,
  sendProblem,
  type SendProblemArgs,
} from '../filters/problem-details.helper';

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
  '/api/auth/verify-password',
  '/api/auth/delete-user',
  '/api/auth/two-factor/enable',
  '/api/auth/two-factor/disable',
  '/api/auth/two-factor/get-totp-uri',
  '/api/auth/two-factor/generate-backup-codes',
  '/api/auth/two-factor/verify-totp',
  '/api/auth/two-factor/verify-backup-code',
]);

const INVITATION_PATH = '/api/auth/organization/invite-member';
export const CHANGE_EMAIL_PATH = '/api/auth/change-email';

export const NETWORK_LIMITED_LOOSE_AUTH_PATHS: ReadonlySet<string> = new Set([
  INVITATION_PATH,
  '/api/auth/sign-in/social',
  '/api/auth/callback/:id',
  '/api/auth/reset-password/:token',
  '/api/auth/verify-email',
]);

const MAILBOX_LIMITED_PATHS: ReadonlySet<string> = new Set([
  ...STRICT_AUTH_PATHS,
  INVITATION_PATH,
  CHANGE_EMAIL_PATH,
]);

export const RETRY_AFTER_AUTH_UNAVAILABLE_SECONDS = 5;

const AUTH_PREFIX = '/api/auth/';
const SIGN_IN_PATH = '/api/auth/sign-in/email';
const SESSION_READ = 'get-session';
const SESSION_KEY_PREFIX = 'session:';

const keyByClientNetwork = (req: FastifyRequest): string => clientNetworkKey(req.ip);

const sha256Hex = (value: string): string => createHash('sha256').update(value).digest('hex');

function isSessionRead(req: FastifyRequest): boolean {
  return (req.params as Record<string, string | undefined>)['*'] === SESSION_READ;
}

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
  return `auth:account:${route.slice(AUTH_PREFIX.length)}:${sha256Hex(email)}`;
}

function attemptBucketKey(
  req: FastifyRequest,
  route: string,
  email: string,
  knownDevices: KnownDevices,
): string {
  const accountKey = accountBucketKey(route, email);
  const deviceId = route === SIGN_IN_PATH ? knownDevices.identify(req, email) : undefined;
  return deviceId ? `${accountKey}:${deviceId}` : accountKey;
}

export type AuthAttemptSettler = (req: IncomingMessage, statusCode: number) => Promise<void>;

export interface AuthRateLimitConfig {
  readonly authRateLimitMax: number;
  readonly authIpRateLimitMax: number;
  readonly authRateLimitWindowMs: number;
  readonly authRateLimitFailOpen: boolean;
  readonly authSessionRateLimitMax: number;
  readonly authSessionNetworkRateLimitMax: number;
  readonly authSessionRateLimitWindowMs: number;
  readonly readSessionToken: (req: FastifyRequest) => Promise<string | undefined>;
  readonly knownDevices: KnownDevices;
}

export interface AuthRouteConfigs {
  readonly strictAuthRouteConfig: RouteShorthandOptions;
  readonly looseAuthRouteConfig: RouteShorthandOptions;
  readonly networkLimitedAuthRouteConfig: RouteShorthandOptions;
  readonly settleAuthAttempt: AuthAttemptSettler;
}

interface AccountLimiter {
  readonly admit: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;
  readonly settle: AuthAttemptSettler;
}

// Must register before betterAuthHandler — reply.hijack() bypasses NestJS ThrottlerGuard.
export async function registerAuthRateLimits(
  fastify: FastifyInstance,
  redis: Redis,
  config: AuthRateLimitConfig,
  logger: Logger,
): Promise<AuthRouteConfigs> {
  await fastify.register(fastifyRateLimit, networkLimiterOptions(redis, config));
  fastify.addHook('onRequest', refuseUnroutableRequest);

  // The network limit of a credential route counts each client network. This account bucket counts one
  // normalized address per route: the resolved route must be in MAILBOX_LIMITED_PATHS and carry
  // the address in `newEmail` for CHANGE_EMAIL_PATH or `email` elsewhere. A request without a
  // nonempty address is not charged; a normal reset-password request has only a token and a new
  // password, so the network limit alone covers it.
  const accountLimiter = createAccountLimiter(redis, config, logger);
  fastify.addHook('preHandler', accountLimiter.admit);

  return {
    strictAuthRouteConfig: routeLimit(config.authIpRateLimitMax, config.authRateLimitWindowMs),
    ...createLooseRouteConfigs(fastify, config),
    settleAuthAttempt: accountLimiter.settle,
  };
}

function routeLimit(max: number, timeWindow: number): RouteShorthandOptions {
  return { config: { rateLimit: { max, timeWindow, keyGenerator: keyByClientNetwork } } };
}

function createLooseRouteConfigs(
  fastify: FastifyInstance,
  config: AuthRateLimitConfig,
): Pick<AuthRouteConfigs, 'looseAuthRouteConfig' | 'networkLimitedAuthRouteConfig'> {
  const timeWindow = config.authSessionRateLimitWindowMs;
  const countAgainstCeiling = fastify.createRateLimit({
    max: config.authSessionNetworkRateLimitMax,
    timeWindow,
    keyGenerator: (req) => `auth-loose-network:${keyByClientNetwork(req)}`,
  });

  const enforceCeiling = async (req: FastifyRequest, reply: FastifyReply) => {
    const ceiling = await countAgainstCeiling(req);
    if (ceiling.isAllowed) return;
    if (ceiling.isExceeded) return sendProblem(req, reply, limitExceeded(ceiling.max, ceiling.ttl));
    reply.headers({
      'x-ratelimit-limit': ceiling.max,
      'x-ratelimit-remaining': ceiling.remaining,
      'x-ratelimit-reset': ceiling.ttlInSeconds,
    });
  };

  const looseLimit: RateLimitOptions = {
    max: config.authSessionRateLimitMax,
    timeWindow,
    keyGenerator: keyByClientNetwork,
    onExceeded: (req) => void countAgainstCeiling(req, { refund: true }),
  };

  return {
    networkLimitedAuthRouteConfig: {
      onRequest: enforceCeiling,
      config: { rateLimit: looseLimit },
    },
    looseAuthRouteConfig: {
      onRequest: enforceCeiling,
      config: {
        rateLimit: {
          ...looseLimit,
          keyGenerator: async (req) => {
            const token = await config.readSessionToken(req);
            return token ? `${SESSION_KEY_PREFIX}${sha256Hex(token)}` : keyByClientNetwork(req);
          },
          allowList: (req, key) => isSessionRead(req) && !key.startsWith(SESSION_KEY_PREFIX),
        },
      },
    },
  };
}

function networkLimiterOptions(
  redis: Redis,
  { authRateLimitMax, authRateLimitWindowMs }: AuthRateLimitConfig,
): RateLimitPluginOptions {
  return {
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
        // Shared helper so a rate-limit 429 has the same shape as a ThrottlerGuard 429.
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
  };
}

async function refuseUnroutableRequest(req: FastifyRequest, reply: FastifyReply) {
  if (!req.routeOptions.url?.startsWith(AUTH_PREFIX)) return;
  if (!describesItsOriginPlainly(req)) {
    return sendProblem(req, reply, { status: HttpStatus.BAD_REQUEST });
  }
  if (req.url.startsWith(AUTH_PREFIX) && isCanonicalPath(req.url)) return;
  return sendProblem(req, reply, { status: HttpStatus.NOT_FOUND });
}

const ACCOUNT_LIMITER_UNAVAILABLE: SendProblemArgs = {
  status: HttpStatus.SERVICE_UNAVAILABLE,
  detail: 'Authentication is temporarily unavailable. Retry shortly.',
  headers: { 'retry-after': String(RETRY_AFTER_AUTH_UNAVAILABLE_SECONDS) },
};

function createAccountLimiter(
  redis: Redis,
  config: AuthRateLimitConfig,
  logger: Logger,
): AccountLimiter {
  const { authRateLimitMax, authRateLimitWindowMs, authRateLimitFailOpen, knownDevices } = config;
  const signInAttempts = new WeakMap<IncomingMessage, string>();

  function refuseUncountedAttempt(req: FastifyRequest, reply: FastifyReply, err: unknown) {
    if (authRateLimitFailOpen) {
      logger.warn({ err }, 'Account rate-limit Redis error (fail-open)');
      return;
    }

    logger.error({ err }, 'Account rate-limit Redis error (fail-closed)');
    return sendProblem(req, reply, ACCOUNT_LIMITER_UNAVAILABLE);
  }

  return {
    async admit(req, reply) {
      // Match on the ROUTE Fastify resolved, not the raw URL: find-my-way percent-decodes before
      // routing, so a raw-string check on req.url (`/sign-in/%65mail`) would miss a request that
      // actually hit the strict credential route and let it skip the account-wide limiter.
      const matchedRoute = req.routeOptions?.url;
      if (!matchedRoute || !MAILBOX_LIMITED_PATHS.has(matchedRoute)) return;
      const addressField = matchedRoute === CHANGE_EMAIL_PATH ? 'newEmail' : 'email';
      const rawEmail = (req.body as Record<string, unknown> | undefined)?.[addressField];
      if (rawEmail !== undefined && typeof rawEmail !== 'string') {
        return sendProblem(req, reply, { status: HttpStatus.BAD_REQUEST });
      }
      const email = normalizeEmail(rawEmail);
      if (!email) return;

      const key = attemptBucketKey(req, matchedRoute, email, knownDevices);
      try {
        const { count, ttlMs } = await redisFixedWindowIncr(redis, key, authRateLimitWindowMs);
        if (count > authRateLimitMax) {
          return sendProblem(req, reply, limitExceeded(authRateLimitMax, ttlMs));
        }
        if (matchedRoute === SIGN_IN_PATH) signInAttempts.set(req.raw, key);
        return;
      } catch (err) {
        return refuseUncountedAttempt(req, reply, err);
      }
    },

    async settle(req, statusCode) {
      const key = signInAttempts.get(req);
      if (!key || statusCode !== HttpStatus.OK) return;
      try {
        await redis.del(key);
      } catch (err) {
        logger.warn({ err }, 'Account rate-limit reset failed');
      }
    },
  };
}

function limitExceeded(limit: number, ttlMs: number): SendProblemArgs {
  const retryAfter = Math.max(1, Math.ceil(ttlMs / 1000));
  return {
    status: HttpStatus.TOO_MANY_REQUESTS,
    detail: `Rate limit exceeded. Try again in ${retryAfter} seconds.`,
    headers: {
      'retry-after': String(retryAfter),
      'x-ratelimit-limit': String(limit),
      'x-ratelimit-remaining': '0',
      'x-ratelimit-reset': String(retryAfter),
    },
    extra: { retryAfter },
  };
}
