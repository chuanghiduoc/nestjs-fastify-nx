import { describe, it, expect, beforeAll } from 'vitest';
import { BETTER_AUTH_INSTANCE, type BetterAuthInstance } from '@nestjs-fastify-nx/infra/auth';
import { createTestApp, type TestAppContext } from '../test-app';

interface LimiterRelevantOptions {
  rateLimit?: { enabled?: boolean };
  advanced?: { ipAddress?: { trustedProxies?: readonly string[] } };
}

describe('Better Auth built-in limiter', () => {
  let ctx: TestAppContext;

  beforeAll(async () => {
    ctx = await createTestApp();
  }, 120_000);

  it('is configured instead of relying on its shared fallback bucket', () => {
    const auth = ctx.app.get<BetterAuthInstance>(BETTER_AUTH_INSTANCE);
    const options = auth.options as LimiterRelevantOptions;

    const disabled = options.rateLimit?.enabled === false;
    const proxyAware = (options.advanced?.ipAddress?.trustedProxies?.length ?? 0) > 0;

    expect(disabled || proxyAware).toBe(true);
  });
});
