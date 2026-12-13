import { describe, expect, it } from 'vitest';
import { isOwnerRetainedViolation } from './owner-retained-violation';

const rejectedBy = (index: string) => ({
  meta: { driverAdapterError: { cause: { constraint: { index } } } },
});

const rejectedAtCommit = (
  overrides: Partial<{ name: string; kind: string; originalCode: string; index: string }> = {},
) =>
  Object.assign(
    new Error('RestrictViolation', {
      cause: {
        kind: overrides.kind ?? 'RestrictViolation',
        originalCode: overrides.originalCode ?? '23001',
        constraint: { index: overrides.index ?? 'members_owner_retained' },
      },
    }),
    { name: overrides.name ?? 'DriverAdapterError' },
  );

describe('isOwnerRetainedViolation', () => {
  it('recognises the owner retention constraint during a Prisma statement', () => {
    expect(isOwnerRetainedViolation(rejectedBy('members_owner_retained'))).toBe(true);
  });

  it('recognises PostgreSQL rejecting the deferred constraint at transaction commit', () => {
    expect(isOwnerRetainedViolation(rejectedAtCommit())).toBe(true);
  });

  it.each([
    rejectedBy('members_role_defined'),
    rejectedAtCommit({ index: 'organization_roles_unheld' }),
    rejectedAtCommit({ originalCode: '25P02' }),
    rejectedAtCommit({ kind: 'ForeignKeyConstraintViolation' }),
    rejectedAtCommit({ name: 'Error' }),
    new Error('connection lost'),
    null,
    undefined,
  ])('ignores any other failure', (error) => {
    expect(isOwnerRetainedViolation(error)).toBe(false);
  });
});
