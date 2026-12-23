import type { JobsOptions, Queue } from 'bullmq';
import { describe, expect, it, vi } from 'vitest';
import { EMAIL_TEMPLATES } from '@nestjs-fastify-nx/shared';
import { createAuthMailDispatcher } from './auth-mail-dispatcher';

const MINUTE_MS = 60_000;

function retryWindowMs({ attempts = 1, backoff }: JobsOptions): number {
  if (typeof backoff !== 'object' || backoff.type !== 'exponential') return 0;
  return (backoff.delay ?? 0) * (2 ** (attempts - 1) - 1);
}

describe('auth e-mail retry window', () => {
  it('outlasts a thirty-minute SMTP outage and ends before a reset link expires', async () => {
    const add = vi.fn().mockResolvedValue(undefined);
    const queue = { add, name: 'email-notification' } as unknown as Queue;

    await createAuthMailDispatcher(queue).send({
      to: 'user@example.com',
      subject: 'Reset your password',
      body: '<p>link</p>',
      templateId: EMAIL_TEMPLATES.PASSWORD_RESET,
    });

    const window = retryWindowMs(add.mock.calls[0][2] as JobsOptions);
    expect(window).toBeGreaterThanOrEqual(30 * MINUTE_MS);
    expect(window).toBeLessThan(60 * MINUTE_MS);
  });
});
