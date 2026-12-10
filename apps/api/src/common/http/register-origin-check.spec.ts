import { describe, expect, it } from 'vitest';
import { isCrossSiteWrite } from './register-origin-check';

const ALLOWED = ['https://app.example.com'];

const write = (headers: Record<string, string>, method = 'POST') =>
  isCrossSiteWrite({ method, headers, host: 'api.example.com' }, ALLOWED);

describe('isCrossSiteWrite', () => {
  it.each(['GET', 'HEAD', 'OPTIONS'])('never flags a %s request', (method) => {
    expect(write({ origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' }, method)).toBe(
      false,
    );
  });

  it('accepts a write from a client that sends no browser origin headers', () => {
    expect(write({})).toBe(false);
  });

  it.each(['cross-site', 'same-site'])('accepts a %s write from an allowed origin', (fetchSite) => {
    expect(write({ origin: 'https://app.example.com', 'sec-fetch-site': fetchSite })).toBe(false);
  });

  it.each(['same-origin', 'none'])('accepts a write the browser marks %s', (fetchSite) => {
    expect(write({ 'sec-fetch-site': fetchSite })).toBe(false);
  });

  it.each(['cross-site', 'same-site'])(
    'flags a %s write from an origin that is not allowed',
    (fetchSite) => {
      expect(write({ origin: 'https://evil.example', 'sec-fetch-site': fetchSite })).toBe(true);
    },
  );

  it('flags a cross-site write that hides its origin', () => {
    expect(write({ origin: 'null', 'sec-fetch-site': 'cross-site' })).toBe(true);
  });

  it('accepts an older browser whose origin matches the request host', () => {
    expect(write({ origin: 'https://api.example.com' })).toBe(false);
  });

  it.each(['https://evil.example', 'null', 'https://api.example.com.evil.example'])(
    'flags an older browser writing from %s',
    (origin) => {
      expect(write({ origin })).toBe(true);
    },
  );
});
