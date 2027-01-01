import { describe, expect, it } from 'vitest';
import { validateConfig } from './env.validation';

const baseDevEnv = {
  DATABASE_URL: 'postgresql://user:pw@localhost:5432/db',
  BETTER_AUTH_SECRET: 'a'.repeat(32),
};

const baseProdEnv = {
  ...baseDevEnv,
  NODE_ENV: 'production',
  CORS_ORIGINS: 'https://example.com',
  STORAGE_ACCESS_KEY: 'real-key',
  STORAGE_SECRET_KEY: 'real-secret',
  BETTER_AUTH_URL: 'https://api.example.com',
  FRONTEND_BASE_URL: 'https://app.example.com',
  BULL_BOARD_PASSWORD: 'strong-pw',
  REDIS_CACHE_PASSWORD: 'cache-pw',
  REDIS_QUEUE_PASSWORD: 'queue-pw',
  TRUST_PROXY_CIDRS: 'none',
};

describe('validateConfig', () => {
  it('accepts a valid development environment', () => {
    expect(() => validateConfig(baseDevEnv)).not.toThrow();
  });

  it('rejects a missing DATABASE_URL', () => {
    const { DATABASE_URL: _url, ...rest } = baseDevEnv;
    expect(() => validateConfig(rest)).toThrow();
  });

  it('applies safe defaults for auth rate-limit and body-limit caps', () => {
    const result = validateConfig(baseDevEnv);
    expect(result.AUTH_RATE_LIMIT_MAX).toBe(5);
    expect(result.AUTH_IP_RATE_LIMIT_MAX).toBe(50);
    expect(result.AUTH_RATE_LIMIT_WINDOW_MS).toBe(900_000);
    expect(result.AUTH_RATE_LIMIT_FAIL_OPEN).toBe(false);
    expect(result.HTTP_BODY_LIMIT_BYTES).toBe(1_048_576);
    expect(result.UPLOAD_MAX_FILE_BYTES).toBe(10_485_760);
  });

  it('accepts the largest UPLOAD_MAX_FILE_BYTES the stored_files.size column can hold', () => {
    const result = validateConfig({ ...baseDevEnv, UPLOAD_MAX_FILE_BYTES: '2147483647' });
    expect(result.UPLOAD_MAX_FILE_BYTES).toBe(2_147_483_647);
  });

  it('rejects an UPLOAD_MAX_FILE_BYTES that overflows the stored_files.size column', () => {
    expect(() => validateConfig({ ...baseDevEnv, UPLOAD_MAX_FILE_BYTES: '2147483648' })).toThrow();
  });

  it('reads upload concurrency limits as positive integer strings', () => {
    const result = validateConfig({ ...baseDevEnv, UPLOAD_MAX_CONCURRENT_REQUESTS_PER_USER: '3' });
    expect(result.UPLOAD_MAX_CONCURRENT_REQUESTS_PER_USER).toBe(3);
    expect(result.UPLOAD_MAX_CONCURRENT_REQUESTS).toBe(4);
  });

  it.each(['1.0', '1e1', '0', '-1'])(
    'rejects upload concurrency limit %s that the runtime reader would ignore',
    (value) => {
      expect(() =>
        validateConfig({ ...baseDevEnv, UPLOAD_MAX_CONCURRENT_REQUESTS_PER_USER: value }),
      ).toThrow();
    },
  );

  it('leaves UPLOAD_SPOOL_DIR unset by default and accepts an absolute path', () => {
    expect(validateConfig(baseDevEnv).UPLOAD_SPOOL_DIR).toBeUndefined();
    expect(
      validateConfig({ ...baseDevEnv, UPLOAD_SPOOL_DIR: '' }).UPLOAD_SPOOL_DIR,
    ).toBeUndefined();
    expect(
      validateConfig({ ...baseDevEnv, UPLOAD_SPOOL_DIR: ' /var/lib/app/upload-spool ' })
        .UPLOAD_SPOOL_DIR,
    ).toBe('/var/lib/app/upload-spool');
  });

  it('rejects a relative UPLOAD_SPOOL_DIR that would resolve against the working directory', () => {
    expect(() => validateConfig({ ...baseDevEnv, UPLOAD_SPOOL_DIR: 'upload-spool' })).toThrow(
      'UPLOAD_SPOOL_DIR must be an absolute path',
    );
  });

  it('parses CORS_ORIGINS into string array', () => {
    const result = validateConfig({
      ...baseDevEnv,
      CORS_ORIGINS: 'http://localhost:3000,https://app.com',
    });
    expect(result.CORS_ORIGINS).toEqual(['http://localhost:3000', 'https://app.com']);
  });

  it('parses TRUST_PROXY_CIDRS into string array', () => {
    const result = validateConfig({
      ...baseDevEnv,
      TRUST_PROXY_CIDRS: '10.0.0.0/8, loopback',
    });
    expect(result.TRUST_PROXY_CIDRS).toEqual(['10.0.0.0/8', 'loopback']);
  });

  it('defaults TRUST_PROXY_CIDRS to an empty list so no proxy is trusted', () => {
    expect(validateConfig(baseDevEnv).TRUST_PROXY_CIDRS).toEqual([]);
  });

  it('rejects a TRUST_PROXY_CIDRS entry proxy-addr cannot compile', () => {
    expect(() => validateConfig({ ...baseDevEnv, TRUST_PROXY_CIDRS: 'not-an-ip' })).toThrow(
      /TRUST_PROXY_CIDRS/,
    );
  });

  it.each(['none', 'NONE', ' None '])('reads TRUST_PROXY_CIDRS=%j as no proxy', (value) => {
    const env = { ...baseProdEnv, TRUST_PROXY_CIDRS: value };
    expect(validateConfig(env).TRUST_PROXY_CIDRS).toEqual([]);
  });

  it('rejects none next to another TRUST_PROXY_CIDRS entry', () => {
    expect(() => validateConfig({ ...baseDevEnv, TRUST_PROXY_CIDRS: 'none,10.0.0.0/8' })).toThrow(
      /TRUST_PROXY_CIDRS/,
    );
  });

  it.each([undefined, '', ' , '])(
    'rejects TRUST_PROXY_CIDRS=%j in production, which does not say if a proxy exists',
    (value) => {
      expect(() => validateConfig({ ...baseProdEnv, TRUST_PROXY_CIDRS: value })).toThrow(
        /TRUST_PROXY_CIDRS/,
      );
    },
  );

  it('rejects a network ceiling below the limit of one session', () => {
    const env = { ...baseDevEnv, AUTH_SESSION_RATE_LIMIT_MAX: '601' };
    expect(() => validateConfig({ ...env, AUTH_SESSION_NETWORK_RATE_LIMIT_MAX: '600' })).toThrow(
      /AUTH_SESSION_NETWORK_RATE_LIMIT_MAX/,
    );
    expect(
      validateConfig({ ...env, AUTH_SESSION_NETWORK_RATE_LIMIT_MAX: '601' })
        .AUTH_SESSION_NETWORK_RATE_LIMIT_MAX,
    ).toBe(601);
  });

  it.each([
    [undefined, 600],
    ['60', 600],
    ['1000', 1000],
  ])('raises an unset network ceiling to the session limit %s when needed', (max, ceiling) => {
    const env = { ...baseDevEnv, AUTH_SESSION_RATE_LIMIT_MAX: max };
    expect(validateConfig(env).AUTH_SESSION_NETWORK_RATE_LIMIT_MAX).toBe(ceiling);
  });

  it('rejects a non-postgres DATABASE_URL in production', () => {
    expect(() => validateConfig({ ...baseProdEnv, DATABASE_URL: 'mysql://localhost/db' })).toThrow(
      /DATABASE_URL/,
    );
  });

  it('rejects default minio credentials in production', () => {
    expect(() => validateConfig({ ...baseProdEnv, STORAGE_ACCESS_KEY: 'minioadmin' })).toThrow(
      /STORAGE_ACCESS_KEY/,
    );
  });

  it('rejects an unauthenticated cache in production', () => {
    const { REDIS_CACHE_PASSWORD: _pw, ...rest } = baseProdEnv;
    expect(() => validateConfig(rest)).toThrow(/REDIS_CACHE_PASSWORD/);
  });

  it('rejects an unauthenticated queue in production', () => {
    const { REDIS_QUEUE_PASSWORD: _pw, ...rest } = baseProdEnv;
    expect(() => validateConfig(rest)).toThrow(/REDIS_QUEUE_PASSWORD/);
  });

  it('rejects empty CORS_ORIGINS in production', () => {
    expect(() => validateConfig({ ...baseProdEnv, CORS_ORIGINS: '' })).toThrow(/CORS_ORIGINS/);
  });

  it('rejects default bull board password in production', () => {
    expect(() => validateConfig({ ...baseProdEnv, BULL_BOARD_PASSWORD: 'admin' })).toThrow(
      /BULL_BOARD_PASSWORD/,
    );
  });

  it('rejects missing BETTER_AUTH_SECRET in production', () => {
    const { BETTER_AUTH_SECRET: _s, ...rest } = baseProdEnv;
    expect(() => validateConfig(rest)).toThrow(/BETTER_AUTH_SECRET/);
  });

  it('rejects empty BETTER_AUTH_SECRET in production (treated as unset)', () => {
    expect(() => validateConfig({ ...baseProdEnv, BETTER_AUTH_SECRET: '' })).toThrow(
      /BETTER_AUTH_SECRET/,
    );
  });

  it('requires stable API and frontend origins in production', () => {
    expect(() => validateConfig({ ...baseProdEnv, BETTER_AUTH_URL: '' })).toThrow(
      /BETTER_AUTH_URL/,
    );
    expect(() => validateConfig({ ...baseProdEnv, FRONTEND_BASE_URL: '' })).toThrow(
      /FRONTEND_BASE_URL/,
    );
  });

  it('rejects too-short BETTER_AUTH_SECRET (<32 chars) in development', () => {
    expect(() => validateConfig({ ...baseDevEnv, BETTER_AUTH_SECRET: 'short' })).toThrow(
      /BETTER_AUTH_SECRET/,
    );
  });

  it('treats empty BETTER_AUTH_URL as unset (not as a malformed url)', () => {
    expect(() => validateConfig({ ...baseDevEnv, BETTER_AUTH_URL: '' })).not.toThrow();
  });

  it('rejects the cache password that .env.example publishes', () => {
    expect(() =>
      validateConfig({ ...baseProdEnv, REDIS_CACHE_PASSWORD: 'cache_dev_password' }),
    ).toThrow(/REDIS_CACHE_PASSWORD/);
  });

  it('accepts a valid production environment', () => {
    expect(() => validateConfig(baseProdEnv)).not.toThrow();
  });
});
