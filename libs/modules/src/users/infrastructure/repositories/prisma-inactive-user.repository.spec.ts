import { describe, expect, it } from 'vitest';
import { isRefusedDeletion } from './prisma-inactive-user.repository';

describe('isRefusedDeletion', () => {
  it('accepts a lost write conflict and no other failure', () => {
    const conflict = {
      meta: { driverAdapterError: { cause: { kind: 'TransactionWriteConflict' } } },
    };

    expect(isRefusedDeletion(conflict)).toBe(true);
    expect(isRefusedDeletion(new Error('connection lost'))).toBe(false);
  });
});
