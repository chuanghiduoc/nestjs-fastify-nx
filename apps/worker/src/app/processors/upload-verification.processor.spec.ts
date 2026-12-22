import { AsyncLocalStorage } from 'node:async_hooks';
import { describe, expect, it, vi } from 'vitest';
import type { CommandBus } from '@nestjs/cqrs';
import type { ConfigService } from '@nestjs/config';
import { UnrecoverableError, type Job } from 'bullmq';
import { ClsService } from 'nestjs-cls';
import { REQUEST_CONTEXT_KEYS, type RequestContextStore } from '@nestjs-fastify-nx/core';
import {
  VerifyUploadCommand,
  type UploadVerificationRequest,
} from '@nestjs-fastify-nx/modules/upload';
import { UploadVerificationProcessor } from './upload-verification.processor';

const ORGANIZATION_ID = '01900000-0000-7000-8000-00000000a001';

function build() {
  const cls = new ClsService<RequestContextStore>(new AsyncLocalStorage());
  const commandBus = { execute: vi.fn().mockResolvedValue('verified') };
  const config = { get: vi.fn().mockReturnValue(5) };
  const processor = new UploadVerificationProcessor(
    commandBus as unknown as CommandBus,
    config as unknown as ConfigService<never, true>,
    cls,
  );
  return { processor, commandBus, cls };
}

const job = (attemptsMade = 0) =>
  ({
    data: {
      organizationId: ORGANIZATION_ID,
      key: 'files/u/f.png',
      declaredContentType: 'image/png',
      bucket: 'uploads',
      correlationId: 'corr-1',
    },
    attemptsMade,
    opts: { attempts: 3 },
  }) as Job<UploadVerificationRequest>;

// The lifecycle itself is covered by VerifyUploadHandler's spec; this only pins the transport
// contract, so the api and the worker cannot drift apart on the payload shape.
describe('UploadVerificationProcessor', () => {
  it('dispatches the shared verification command with the job payload', async () => {
    const { processor, commandBus } = build();

    await processor.process(job());

    expect(commandBus.execute).toHaveBeenCalledWith(
      new VerifyUploadCommand({
        key: 'files/u/f.png',
        declaredContentType: 'image/png',
        bucket: 'uploads',
        correlationId: 'corr-1',
        finalAttempt: false,
      }),
    );
  });

  it.each([
    [1, false],
    [2, true],
    [3, true],
  ])(
    'after %i failed attempts of 3 tells the command whether this one is the last: %s',
    async (attemptsMade, finalAttempt) => {
      const { processor, commandBus } = build();

      await processor.process(job(attemptsMade));

      expect(commandBus.execute).toHaveBeenCalledWith(
        new VerifyUploadCommand({
          key: 'files/u/f.png',
          declaredContentType: 'image/png',
          bucket: 'uploads',
          correlationId: 'corr-1',
          finalAttempt,
        }),
      );
    },
  );

  it('runs the command inside the organization of the job and leaves no context behind', async () => {
    const { processor, commandBus, cls } = build();
    commandBus.execute.mockImplementation(() =>
      Promise.resolve(cls.get(REQUEST_CONTEXT_KEYS.organizationId)),
    );

    await processor.process(job());

    await expect(commandBus.execute.mock.results[0].value).resolves.toBe(ORGANIZATION_ID);
    expect(cls.isActive()).toBe(false);
  });

  it('refuses a job without an organization instead of running it unscoped', async () => {
    const { processor, commandBus } = build();
    const legacy = job();
    Object.assign(legacy.data, { organizationId: undefined });

    await expect(processor.process(legacy)).rejects.toBeInstanceOf(UnrecoverableError);
    expect(commandBus.execute).not.toHaveBeenCalled();
  });
});
