import 'reflect-metadata';
import { validateSync } from 'class-validator';
import { describe, expect, it } from 'vitest';
import { IsStorableTime } from './is-storable-time';

class TimeFixture {
  @IsStorableTime()
  at!: Date;
}

function brokenRules(time: string): string[] {
  const fixture = Object.assign(new TimeFixture(), { at: new Date(time) });
  return validateSync(fixture).flatMap((error) => Object.keys(error.constraints ?? {}));
}

describe('IsStorableTime', () => {
  it.each([
    ['0000-12-31T23:59:59.999Z', ['minDate']],
    ['0001-01-01T00:00:00.000Z', []],
    ['9999-12-31T23:59:59.999Z', []],
    ['+010000-01-01T00:00:00.000Z', ['maxDate']],
  ])('checks %s against the range that PostgreSQL stores', (time, rules) => {
    expect(brokenRules(time)).toEqual(rules);
  });

  it('refuses a value that is not a date', () => {
    expect(brokenRules('not-a-date')).toContain('isDate');
  });
});
