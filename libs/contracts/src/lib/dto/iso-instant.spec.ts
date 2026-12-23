import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { describe, expect, it } from 'vitest';
import { IsoInstant } from './iso-instant';

class Window {
  @IsoInstant()
  from!: Date;
}

function problemsOf(from: unknown) {
  return validateSync(plainToInstance(Window, { from }));
}

describe('IsoInstant', () => {
  it('reads an ISO 8601 instant', () => {
    expect(problemsOf('2026-08-01T00:00:00.000Z')).toHaveLength(0);
  });

  it.each([
    '03/04/2030',
    '2026-08-01T00:00:00',
    '2026-02-31T00:00:00Z',
    '9999-12-31T23:59:59-07:00',
    '5',
    5,
    true,
    '-000001-01-01T00:00:00.000Z',
    '+010000-01-01T00:00:00.000Z',
  ])('refuses %s', (from) => {
    expect(problemsOf(from)).toHaveLength(1);
  });
});
