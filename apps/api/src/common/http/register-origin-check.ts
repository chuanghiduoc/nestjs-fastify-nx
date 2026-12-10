import { HttpStatus } from '@nestjs/common';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { sendProblem } from '../filters/problem-details.helper';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const SAME_ORIGIN_FETCH_SITES = new Set(['same-origin', 'none']);

export interface OriginCheckOptions {
  readonly allowedOrigins: readonly string[];
  readonly exemptPrefixes: readonly string[];
}

function sharesRequestHost(origin: string, host: string | undefined): boolean {
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

export function isCrossSiteWrite(
  req: Pick<FastifyRequest, 'method' | 'headers' | 'host'>,
  allowedOrigins: readonly string[],
): boolean {
  if (SAFE_METHODS.has(req.method)) return false;
  const { origin } = req.headers;
  const fetchSite = req.headers['sec-fetch-site'];
  if (origin !== undefined && allowedOrigins.includes(origin)) return false;
  if (typeof fetchSite === 'string') return !SAME_ORIGIN_FETCH_SITES.has(fetchSite);
  if (origin === undefined) return false;
  return !sharesRequestHost(origin, req.host);
}

export function registerOriginCheck(fastify: FastifyInstance, options: OriginCheckOptions): void {
  const { allowedOrigins, exemptPrefixes } = options;
  fastify.addHook('onRequest', async (req, reply) => {
    if (exemptPrefixes.some((prefix) => req.url.startsWith(prefix))) return;
    if (!isCrossSiteWrite(req, allowedOrigins)) return;
    return sendProblem(req, reply, {
      status: HttpStatus.FORBIDDEN,
      detail: 'Cross-site requests may not change state.',
    });
  });
}
