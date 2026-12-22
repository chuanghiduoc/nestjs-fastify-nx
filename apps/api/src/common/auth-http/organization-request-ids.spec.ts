import { describe, expect, it } from 'vitest';
import { findMalformedIdErrors } from './organization-request-ids';

const ID = '01900000-0000-7000-8000-00000000a001';

describe('findMalformedIdErrors', () => {
  it.each([
    ['no input', undefined],
    ['a cleared id', { organizationId: null }],
    ['an email address in place of a member id', { memberIdOrEmail: 'member@example.test' }],
    ['a list of ids', { teamId: [ID, ID] }],
    ['an id in the metadata of the caller', { metadata: { userId: 'external-7' } }],
  ])('accepts %s', (_name, input) => {
    expect(findMalformedIdErrors(input)).toEqual([]);
  });

  it.each([
    ['an empty id', { organizationId: '' }, 'organizationId'],
    ['a number', { userId: 5 }, 'userId'],
    ['a malformed id in a list', { teamId: [ID, 'x'] }, 'teamId[1]'],
  ])('reports %s', (_name, input, path) => {
    expect(findMalformedIdErrors(input)).toMatchObject([
      { path, code: 'invalid_uuid', rule: 'isUuid' },
    ]);
  });

  it('reports data that is not an object', () => {
    expect(findMalformedIdErrors({ data: 'x' })).toMatchObject([
      { path: 'data', code: 'wrong_type', rule: 'isObject' },
    ]);
  });
});
