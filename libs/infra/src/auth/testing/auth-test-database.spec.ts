import { describe, expect, it } from 'vitest';
import { combineFailures } from './auth-test-database';

describe('combineFailures', () => {
  it('returns the only failure unchanged with its stack', () => {
    const failure = new TypeError(
      'shutdown failed for postgresql://probe-user:probe-secret@localhost:5432/probe_db',
    );
    const stack = failure.stack;

    const combined = combineFailures([failure]);

    expect(combined).toBe(failure);
    expect((combined as Error).stack).toBe(stack);
  });

  it('returns an AggregateError with the failures in order and a message without addresses', () => {
    const first = new Error(
      'shutdown failed for postgresql://probe-user:probe-secret@localhost:5432/probe_db',
    );
    const second = new RangeError('drop failed with probe-secret');
    const firstStack = first.stack;
    const secondStack = second.stack;

    const combined = combineFailures([first, second]);

    expect(combined).toBeInstanceOf(AggregateError);
    const aggregate = combined as AggregateError;
    expect(aggregate.errors).toHaveLength(2);
    expect(aggregate.errors[0]).toBe(first);
    expect(aggregate.errors[1]).toBe(second);
    expect(first.stack).toBe(firstStack);
    expect(second.stack).toBe(secondStack);
    expect(aggregate.message).not.toContain('probe');
    expect(aggregate.message).not.toContain('postgresql://');
  });

  it('keeps failures that are not Error values in order', () => {
    const combined = combineFailures(['first', null]);

    expect(combined).toBeInstanceOf(AggregateError);
    expect((combined as AggregateError).errors).toEqual(['first', null]);
  });
});
