import { afterEach, describe, expect, it, vi } from 'vitest';
import { requestReceiveTimeoutMs } from './request-receive-timeout';

describe('requestReceiveTimeoutMs', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('outlasts the configured upload timeout by thirty seconds', () => {
    vi.stubEnv('UPLOAD_REQUEST_TIMEOUT_MS', '60000');

    expect(requestReceiveTimeoutMs()).toBe(90_000);
  });

  it.each(['60000.0', '6e4', ' 60000 '])(
    'reads %s the same way the configuration validator does',
    (value) => {
      vi.stubEnv('UPLOAD_REQUEST_TIMEOUT_MS', value);

      expect(requestReceiveTimeoutMs()).toBe(90_000);
    },
  );

  it.each(['abc', '0', '-5', '1.5'])('falls back to the default for %s', (value) => {
    vi.stubEnv('UPLOAD_REQUEST_TIMEOUT_MS', value);

    expect(requestReceiveTimeoutMs()).toBe(930_000);
  });

  it('follows the default upload timeout when none is configured', () => {
    vi.stubEnv('UPLOAD_REQUEST_TIMEOUT_MS', '');

    expect(requestReceiveTimeoutMs()).toBe(930_000);
  });
});
