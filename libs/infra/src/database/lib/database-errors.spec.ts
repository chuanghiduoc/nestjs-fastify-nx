import { SqlConnectionError, SqlQueryError } from '@prisma/orm-family-sql/errors';
import { describe, expect, it } from 'vitest';
import {
  isConnectionFailure,
  isForeignKeyViolation,
  isOwnerRetainedViolation,
  isUniqueViolation,
  isWriteConflict,
} from './database-errors';

const refused = (sqlState: string, constraint?: string) =>
  new SqlQueryError('refused', { sqlState, constraint });
const wrapped = (cause: unknown) => new Error('transaction failed', { cause });

describe('database errors', () => {
  it('recognises the owner retention rule, also when the commit wraps it', () => {
    const violation = refused('23001', 'members_owner_retained');

    expect(isOwnerRetainedViolation(violation)).toBe(true);
    expect(isOwnerRetainedViolation(wrapped(violation))).toBe(true);
  });

  it.each([
    refused('23001', 'organization_roles_unheld'),
    refused('23503', 'members_owner_retained'),
    refused('25P02'),
    new Error('connection lost'),
    null,
    undefined,
  ])('ignores a failure that is not the owner retention rule', (error) => {
    expect(isOwnerRetainedViolation(error)).toBe(false);
  });

  it('accepts only the foreign keys that the caller names', () => {
    const violation = refused('23503', 'api_keys_createdById_fkey');

    expect(isForeignKeyViolation(violation, ['api_keys_createdById_fkey'])).toBe(true);
    expect(isForeignKeyViolation(violation, ['api_keys_organizationId_fkey'])).toBe(false);
    expect(isForeignKeyViolation(refused('23503'), ['api_keys_createdById_fkey'])).toBe(false);
  });

  it('separates a duplicate, a write conflict and a lost connection', () => {
    expect(isUniqueViolation(refused('23505'))).toBe(true);
    expect(isWriteConflict(refused('40001'))).toBe(true);
    expect(isWriteConflict(refused('23505'))).toBe(false);
    expect(isConnectionFailure(wrapped(new SqlConnectionError('reset')))).toBe(true);
    expect(isConnectionFailure(refused('23505'))).toBe(false);
  });
});
