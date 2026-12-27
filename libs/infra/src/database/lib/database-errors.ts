import { SqlConnectionError, SqlQueryError } from '@prisma/orm-family-sql/errors';

const SQL_STATE = {
  foreignKeyViolation: '23503',
  uniqueViolation: '23505',
  restrictViolation: '23001',
  serializationFailure: '40001',
} as const;

const OWNER_RETAINED_CONSTRAINT = 'members_owner_retained';
const MAX_CAUSE_DEPTH = 5;

function findInCauses<T extends Error>(
  error: unknown,
  matches: (candidate: unknown) => candidate is T,
): T | undefined {
  let candidate = error;
  for (let depth = 0; depth < MAX_CAUSE_DEPTH && candidate instanceof Error; depth++) {
    if (matches(candidate)) return candidate;
    candidate = candidate.cause;
  }
  return undefined;
}

function queryErrorOf(error: unknown): SqlQueryError | undefined {
  return findInCauses(error, (candidate) => SqlQueryError.is(candidate));
}

export function isConnectionFailure(error: unknown): boolean {
  return findInCauses(error, (candidate) => SqlConnectionError.is(candidate)) !== undefined;
}

export function isUniqueViolation(error: unknown): boolean {
  return queryErrorOf(error)?.sqlState === SQL_STATE.uniqueViolation;
}

export function isForeignKeyViolation(error: unknown, constraints: readonly string[]): boolean {
  const violation = queryErrorOf(error);
  if (violation?.sqlState !== SQL_STATE.foreignKeyViolation) return false;
  return violation.constraint !== undefined && constraints.includes(violation.constraint);
}

export function isConstraintViolation(error: unknown, constraint: string): boolean {
  return queryErrorOf(error)?.constraint === constraint;
}

export function isOwnerRetainedViolation(error: unknown): boolean {
  return (
    queryErrorOf(error)?.sqlState === SQL_STATE.restrictViolation &&
    isConstraintViolation(error, OWNER_RETAINED_CONSTRAINT)
  );
}

export function isWriteConflict(error: unknown): boolean {
  return queryErrorOf(error)?.sqlState === SQL_STATE.serializationFailure;
}
