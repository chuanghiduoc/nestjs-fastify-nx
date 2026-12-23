import { describe, expect, it } from 'vitest';
import { Term, TERM_TYPE } from './term.entity';

function term(version: string, publishedAt: Date | null = null): Term {
  return Term.create({
    type: TERM_TYPE.TERMS_OF_SERVICE,
    version,
    content: 'body',
    publishedAt,
  });
}

describe('Term', () => {
  it.each(['1', 'v1.0_rc-2', 'v'.repeat(50)])('accepts the version label %j', (version) => {
    expect(term(version).version).toBe(version);
  });

  it.each(['', '-nope', 'has space', 'v'.repeat(51)])('rejects the version label %j', (version) => {
    expect(() => term(version)).toThrow(
      expect.objectContaining({
        kind: 'validation',
        violations: [expect.objectContaining({ path: 'version', code: 'invalid_version' })],
      }),
    );
  });

  it('takes the publication time only while it is a draft', () => {
    const first = new Date('2026-08-01');
    const later = new Date('2026-09-01');
    const published = term('v1').publishedAtOrNow(first);

    expect(published.publishedAt).toEqual(first);
    expect(published.publishedAtOrNow(later).publishedAt).toEqual(first);
  });
});
