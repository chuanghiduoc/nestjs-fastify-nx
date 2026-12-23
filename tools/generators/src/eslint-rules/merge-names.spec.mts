import { describe, expect, it } from 'vitest';
import { mergeNames } from './merge-names.mjs';

describe('mergeNames', () => {
  it('accepts an owner with the name of an inherited object property', () => {
    expect(mergeNames({}, { constructor: ['users'] })).toEqual({ constructor: ['users'] });
  });
});
