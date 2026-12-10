import { describe, expect, it } from 'vitest';
import { isOwnerRetainedViolation } from './owner-retained-violation';

const rejectedBy = (index: string) => ({
  meta: { driverAdapterError: { cause: { constraint: { index } } } },
});

describe('isOwnerRetainedViolation', () => {
  it('recognises the owner retention constraint', () => {
    expect(isOwnerRetainedViolation(rejectedBy('members_owner_retained'))).toBe(true);
  });

  it.each([rejectedBy('members_role_defined'), new Error('connection lost'), null, undefined])(
    'ignores any other failure',
    (error) => {
      expect(isOwnerRetainedViolation(error)).toBe(false);
    },
  );
});
