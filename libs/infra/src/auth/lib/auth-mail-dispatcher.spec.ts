import { inspect } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Logger } from '@nestjs/common';
import * as Sentry from '@sentry/nestjs';
import type { Queue } from 'bullmq';
import { EMAIL_TEMPLATES } from '@nestjs-fastify-nx/shared';
import { createAuthMailDispatcher } from './auth-mail-dispatcher';

vi.mock('@sentry/nestjs', () => ({ captureException: vi.fn() }));

const RESET_TOKEN = 's3cr3t-token';
const MAIL = {
  to: 'ada@example.test',
  subject: 'Reset your password',
  body: `<a href="https://app.example.test/reset?token=${RESET_TOKEN}">Reset</a>`,
  templateId: EMAIL_TEMPLATES.PASSWORD_RESET,
};

function queueWith(add: Queue['add']): Queue {
  return { name: 'email-notification', add } as unknown as Queue;
}

function redisRefusal(): Error {
  return Object.assign(new Error('READONLY You cannot write against a replica'), {
    name: 'ReplyError',
    command: { name: 'evalsha', args: [JSON.stringify(MAIL)] },
  });
}

describe('createAuthMailDispatcher', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.mocked(Sentry.captureException).mockClear();
  });

  it('enqueues the mail under a job id derived from its content', async () => {
    const logged = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const add = vi.fn().mockResolvedValue(undefined);

    await createAuthMailDispatcher(queueWith(add)).send(MAIL);

    expect(add).toHaveBeenCalledExactlyOnceWith(
      EMAIL_TEMPLATES.PASSWORD_RESET,
      MAIL,
      expect.objectContaining({
        jobId: expect.stringMatching(/^auth-email__password-reset__[0-9a-f]{32}$/),
        attempts: 10,
        removeOnComplete: { age: 3_600 },
        removeOnFail: { age: 172_800 },
      }),
    );
    expect(logged).not.toHaveBeenCalled();
    expect(Sentry.captureException).not.toHaveBeenCalled();
  });

  it('logs, reports and rethrows when the queue refuses the mail', async () => {
    const refusal = redisRefusal();
    const logged = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const add = vi.fn().mockRejectedValue(refusal);

    await expect(createAuthMailDispatcher(queueWith(add)).send(MAIL)).rejects.toThrow(
      'Auth email was not queued: ReplyError',
    );

    expect(logged).toHaveBeenCalledExactlyOnceWith(
      { template: EMAIL_TEMPLATES.PASSWORD_RESET, reason: 'ReplyError' },
      'Auth email was not queued; the recipient will not receive it',
    );
    expect(Sentry.captureException).toHaveBeenCalledExactlyOnceWith(refusal, {
      tags: { queue: 'email-notification', template: EMAIL_TEMPLATES.PASSWORD_RESET },
    });
  });

  it('keeps the recipient and the link out of the log line, the Sentry tags and the error it throws', async () => {
    const logged = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const add = vi.fn().mockRejectedValue(redisRefusal());

    const thrown = await createAuthMailDispatcher(queueWith(add))
      .send(MAIL)
      .catch((error: unknown) => error);

    const [, sentryContext] = vi.mocked(Sentry.captureException).mock.calls[0];
    const written = JSON.stringify([logged.mock.calls, sentryContext]) + inspect(thrown);
    expect(written).not.toContain(RESET_TOKEN);
    expect(written).not.toContain(MAIL.to);
  });
});
