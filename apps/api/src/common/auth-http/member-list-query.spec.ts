import { describe, expect, it } from 'vitest';
import { findMemberListErrors } from './member-list-query';

const ID = '01900000-0000-7000-8000-00000000a001';

describe('findMemberListErrors', () => {
  it.each([
    ['no filter', {}],
    ['empty form fields', { sortBy: '', filterField: '', filterValue: 'x' }],
    ['a list of ids', { filterField: 'userId', filterOperator: 'in', filterValue: [ID, ID] }],
    ['a part of a role', { filterField: 'role', filterOperator: 'contains', filterValue: 'own' }],
    [
      'a time range',
      { filterField: 'createdAt', filterOperator: 'gte', filterValue: '2026-01-01T00:00:00Z' },
    ],
  ])('accepts %s', (_name, query) => {
    expect(findMemberListErrors(query)).toEqual([]);
  });

  it.each([
    ['an unknown field', { filterField: 'email' }, 'filterField', 'invalid_enum_value'],
    ['a field without a value', { filterField: 'userId' }, 'filterValue', 'invalid_uuid'],
    ['a malformed id', { filterField: 'userId', filterValue: 'x' }, 'filterValue', 'invalid_uuid'],
    [
      'a malformed time',
      { filterField: 'createdAt', filterValue: '2026-01-01' },
      'filterValue',
      'wrong_type',
    ],
    [
      'one value for a list operator',
      { filterField: 'role', filterOperator: 'in', filterValue: 'owner' },
      'filterValue',
      'wrong_type',
    ],
    [
      'a text operator for an id',
      { filterField: 'userId', filterOperator: 'contains', filterValue: ID },
      'filterOperator',
      'invalid_enum_value',
    ],
    ['a fraction', { limit: '1.5' }, 'limit', 'out_of_range'],
  ])('reports %s', (_name, query, path, code) => {
    expect(findMemberListErrors(query)).toMatchObject([{ path, code }]);
  });
});
