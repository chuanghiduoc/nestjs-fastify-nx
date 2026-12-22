import { describe, expect, it } from 'vitest';
import { API_KEY_PREFIX, generateApiKey, hashApiKey, looksLikeApiKey } from './api-key-secret';

describe('API key secret', () => {
  it('stores a digest and a short fragment, never the raw key', () => {
    const { raw, prefix, hash } = generateApiKey();

    expect(hash).toBe(hashApiKey(raw));
    expect(raw.startsWith(prefix)).toBe(true);
    expect(prefix.length).toBeLessThan(raw.length);
  });

  it('recognizes a generated key', () => {
    expect(looksLikeApiKey(generateApiKey().raw)).toBe(true);
  });

  it.each([
    ['a session token', 'some.session.token.value'],
    ['the display fragment of a key', generateApiKey().prefix],
    ['the bare prefix', API_KEY_PREFIX],
  ])('does not recognize %s', (_name, candidate) => {
    expect(looksLikeApiKey(candidate)).toBe(false);
  });
});
