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

  it('follows the default upload timeout when none is configured', () => {
    vi.stubEnv('UPLOAD_REQUEST_TIMEOUT_MS', '');

    expect(requestReceiveTimeoutMs()).toBe(930_000);
  });
});
