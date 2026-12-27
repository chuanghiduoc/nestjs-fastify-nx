import { boolEnv, intEnv } from '@nestjs-fastify-nx/shared';
import type { Logger } from '@nestjs/common';
import type { SqlMiddleware } from '@prisma/orm-postgres/family-runtime';

const STATE = Symbol('query-logging');

// The parameters can hold personal data and secrets, so production never logs them.
function logsEveryQuery(logger: Logger): boolean {
  if (!boolEnv('DATABASE_LOG_QUERIES')) return false;
  if (process.env['NODE_ENV'] === 'production') {
    logger.warn(
      'DATABASE_LOG_QUERIES is ignored in production — query params must never be logged there',
    );
    return false;
  }
  logger.warn(
    'DATABASE_LOG_QUERIES enabled — every query, including params, is logged at debug level. ' +
      'Development only; never enable in production.',
  );
  return true;
}

export function queryLogging(logger: Logger): SqlMiddleware[] {
  const slowQueryMs = intEnv('DATABASE_SLOW_QUERY_MS', 200);
  const keepsParams = logsEveryQuery(logger);
  const middleware: SqlMiddleware = {
    name: 'query-logging',
    familyId: 'sql',
    beforeEncode(plan, ctx, params) {
      const state = ctx.state(STATE);
      state['query'] = plan.sql;
      if (keepsParams) state['params'] = [...(params?.entries() ?? [])].map(({ value }) => value);
      return Promise.resolve();
    },
    activityEnded(_activity, result, ctx) {
      if (result.kind !== 'statement') return Promise.resolve();
      const { query, params } = ctx.state(STATE);
      const durationMs = Math.round(result.latencyMs);
      if (durationMs > slowQueryMs) {
        logger.warn({ durationMs, query }, 'Slow database query detected');
      }
      if (keepsParams) logger.debug({ durationMs, query, params }, 'Database query');
      return Promise.resolve();
    },
  };
  return [middleware];
}
