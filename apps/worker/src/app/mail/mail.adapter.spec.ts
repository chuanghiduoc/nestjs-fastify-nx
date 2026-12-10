import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { WorkerEnvConfig } from '../../config/env.validation';
import { MailAdapter } from './mail.adapter';

const mocks = vi.hoisted(() => ({
  verify: vi.fn(),
  sendMail: vi.fn(),
}));

vi.mock('nodemailer', () => ({
  createTransport: vi.fn(() => ({ verify: mocks.verify, sendMail: mocks.sendMail })),
}));

function config(overrides: Record<string, unknown> = {}): ConfigService<WorkerEnvConfig, true> {
  const values: Record<string, unknown> = {
    MAIL_HOST: 'smtp.example.test',
    MAIL_PORT: 1025,
    MAIL_DEFAULT_NAME: 'App',
    MAIL_DEFAULT_EMAIL: 'no-reply@example.test',
    MAIL_IGNORE_TLS: false,
    MAIL_SECURE: false,
    MAIL_REQUIRE_TLS: false,
    NODE_ENV: 'production',
    ...overrides,
  };
  return { get: (key: string) => values[key] } as unknown as ConfigService<WorkerEnvConfig, true>;
}

describe('MailAdapter', () => {
  beforeEach(() => {
    mocks.verify.mockReset();
    mocks.sendMail.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('verifies the transport at boot when SMTP is reachable', () => {
    mocks.verify.mockResolvedValue(true);
    const adapter = new MailAdapter(config());

    adapter.onModuleInit();

    expect(mocks.verify).toHaveBeenCalledTimes(1);
  });

  it('finishes module init while SMTP verification is still pending', () => {
    mocks.verify.mockReturnValue(new Promise(() => undefined));
    const adapter = new MailAdapter(config());

    expect(adapter.onModuleInit()).toBeUndefined();
    expect(mocks.verify).toHaveBeenCalledTimes(1);
  });

  it('does not crash the worker when SMTP is briefly unreachable', async () => {
    vi.useFakeTimers();
    const logged = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    mocks.verify.mockRejectedValue(new Error('connection refused'));
    const adapter = new MailAdapter(config());

    adapter.onModuleInit();
    await vi.advanceTimersByTimeAsync(2_500);

    expect(mocks.verify).toHaveBeenCalledTimes(3);
    expect(logged).toHaveBeenCalledExactlyOnceWith(
      { err: expect.any(Error) },
      expect.stringContaining('SMTP transport verification failed'),
    );
  });

  it('stops verifying once the module is destroyed', async () => {
    vi.useFakeTimers();
    const logged = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    mocks.verify.mockRejectedValue(new Error('connection refused'));
    const adapter = new MailAdapter(config());

    adapter.onModuleInit();
    await vi.advanceTimersByTimeAsync(0);
    adapter.onModuleDestroy();
    await vi.advanceTimersByTimeAsync(5_000);

    expect(mocks.verify).toHaveBeenCalledTimes(1);
    expect(logged).not.toHaveBeenCalled();
  });

  it('schedules no retry when verification fails after shutdown began', async () => {
    vi.useFakeTimers();
    let fail: (reason: Error) => void = () => undefined;
    mocks.verify.mockReturnValue(
      new Promise((_resolve, reject) => {
        fail = reject;
      }),
    );
    const adapter = new MailAdapter(config());

    adapter.onModuleInit();
    adapter.onModuleDestroy();
    fail(new Error('connection timeout'));
    await vi.advanceTimersByTimeAsync(0);

    expect(vi.getTimerCount()).toBe(0);
    expect(mocks.verify).toHaveBeenCalledTimes(1);
  });
});
