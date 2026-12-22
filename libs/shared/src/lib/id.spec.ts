import { describe, expect, it } from 'vitest';
import { generateId, isPostgresUuid } from './id';

describe('isPostgresUuid', () => {
  it('accepts an id that this system creates', () => {
    expect(isPostgresUuid(generateId())).toBe(true);
  });

  it('accepts a UUID without a standard version, because a uuid column stores it', () => {
    expect(isPostgresUuid('AAAAAAAA-0000-0000-0000-000000000001')).toBe(true);
  });

  it.each([
    '',
    'order-1',
    '019dd1a5923570db8d5754ef901d8185',
    '019dd1a5-9235-70db-8d57-54ef901d8185\n',
  ])('refuses %j', (value) => {
    expect(isPostgresUuid(value)).toBe(false);
  });
});
