import { describe, expect, it } from 'vitest';
import { toDeletionOutcome } from './prisma-organization-role.repository';

describe('toDeletionOutcome', () => {
  it.each([
    { state: 'has a holder', row: { found: true, holders: 1, deleted: false }, outcome: 'in_use' },
    {
      state: 'is deleted at the same time by another request',
      row: { found: true, holders: 0, deleted: false },
      outcome: 'not_found',
    },
    { state: 'gives no row', row: undefined, outcome: 'not_found' },
  ])('answers $outcome when the role $state', ({ row, outcome }) => {
    expect(toDeletionOutcome(row)).toBe(outcome);
  });
});
