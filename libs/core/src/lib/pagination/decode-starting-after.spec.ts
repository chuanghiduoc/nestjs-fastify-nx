import { describe, expect, it } from 'vitest';
import { encodeCursor, generateId } from '@nestjs-fastify-nx/shared';
import { decodeStartingAfter } from './decode-starting-after';

const REFUSAL = { kind: 'malformed' as const, code: 'invalid_cursor', violations: [] };
const CREATED_AT = new Date('2026-01-02T03:04:05.678Z');

describe('decodeStartingAfter', () => {
  it('returns the position that a cursor holds', () => {
    const id = generateId();

    expect(decodeStartingAfter(encodeCursor(CREATED_AT, id), REFUSAL)).toEqual({
      createdAt: CREATED_AT,
      id,
    });
  });

  it.each([undefined, ''])('starts at the first page for %j', (raw) => {
    expect(decodeStartingAfter(raw, REFUSAL)).toBeUndefined();
  });

  it('refuses a cursor that does not decode with the problem of the caller', () => {
    expect(() => decodeStartingAfter('!!!garbage!!!', REFUSAL)).toThrow(
      expect.objectContaining(REFUSAL),
    );
  });
});
