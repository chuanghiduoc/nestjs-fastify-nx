import { ACCESS_FILTER_TRUNCATED_CODE } from '@nestjs-fastify-nx/shared';
import { DomainException } from '../errors/domain.exception';
import type { AccessFilter } from './authorization.port';

export { ACCESS_FILTER_TRUNCATED_CODE };

export function accessFilterTruncated(): DomainException {
  return new DomainException({
    kind: 'unavailable',
    code: ACCESS_FILTER_TRUNCATED_CODE,
    title: 'Authorization result truncated',
    permanent: false,
    violations: [
      {
        path: 'authorization',
        code: ACCESS_FILTER_TRUNCATED_CODE,
        message:
          'The authorization engine could not enumerate every permitted resource for this request',
      },
    ],
  });
}

/**
 * Folds an engine's answer into a query condition. Returns null when the caller must not run the
 * query at all — a `none` filter with an empty `WHERE` would return the whole table.
 *
 * A truncated enumeration throws rather than narrowing the page: a short list that looks complete
 * is worse than an error, because the caller cannot tell the difference.
 */
export function applyAccessFilter<TWhere extends Record<string, unknown>>(
  base: TWhere,
  filter: AccessFilter,
): TWhere | null {
  switch (filter.kind) {
    case 'all':
      return base;
    case 'none':
      return null;
    case 'predicate':
      return narrow(base, filter.where);
    case 'ids':
      if (filter.truncated) throw accessFilterTruncated();
      if (filter.ids.length === 0) return null;
      return narrow(base, { id: { in: [...filter.ids] } });
  }
}

function narrow<TWhere extends Record<string, unknown>>(
  base: TWhere,
  constraint: Readonly<Record<string, unknown>>,
): TWhere {
  const overlaps = Object.keys(constraint).some((field) => field in base);
  if (!overlaps) return { ...base, ...constraint };
  return { ...base, AND: [...conditionsOf(base['AND']), constraint] };
}

function conditionsOf(existing: unknown): readonly unknown[] {
  if (existing === undefined) return [];
  return Array.isArray(existing) ? (existing as unknown[]) : [existing];
}
