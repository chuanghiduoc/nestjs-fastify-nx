import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ClsServiceManager } from 'nestjs-cls';
import type { RequestContextStore } from '@nestjs-fastify-nx/core';
import { captureException } from '@sentry/nestjs';
import { BetterAuthError } from 'better-auth';
import { APIError } from 'better-auth/api';
import { logBetterAuth } from './better-auth.config';

vi.mock('@sentry/nestjs', () => ({ captureException: vi.fn() }));

describe('logBetterAuth', () => {
  const cls = ClsServiceManager.getClsService<RequestContextStore>();
  const capture = vi.mocked(captureException);

  beforeEach(() => {
    capture.mockClear();
  });

  it('sends an error that Better Auth reports to Sentry under the ids of the request', () => {
    const failure = new Error('connection terminated');

    cls.run(() => {
      cls.set('requestId', 'request-17');
      cls.set('correlationId', 'correlation-17');
      logBetterAuth('error', failure);
    });

    expect(capture).toHaveBeenCalledWith(failure, {
      tags: { requestId: 'request-17', correlationId: 'correlation-17' },
    });
  });

  it('sends an error reported outside a request without request ids', () => {
    const failure = new Error('connection terminated');

    logBetterAuth('error', failure);

    expect(capture).toHaveBeenCalledWith(failure, { tags: {} });
  });

  it('sends a warning and an error message without an error object only to the log', () => {
    logBetterAuth('warn', new Error('slow answer'));
    logBetterAuth('error', 'request failed');

    expect(capture).not.toHaveBeenCalled();
  });

  it.each([
    ['an invalid OAuth state', 'Failed to parse state', new BetterAuthError('State mismatch')],
    ['an invalid OAuth callback', 'INVALID_CALLBACK_REQUEST', new Error('invalid input')],
    ['a refused request', 'refused', new APIError('FORBIDDEN')],
  ])('keeps %s only in the log', (_case, message, failure) => {
    logBetterAuth('error', message, failure);

    expect(capture).not.toHaveBeenCalled();
  });

  it.each([
    ['a database failure while the OAuth state is read', 'Failed to parse state', new Error('db')],
    ['a server error', 'INTERNAL_SERVER_ERROR', new APIError('INTERNAL_SERVER_ERROR')],
  ])('sends %s to Sentry', (_case, message, failure) => {
    logBetterAuth('error', message, failure);

    expect(capture).toHaveBeenCalledWith(failure, { tags: {} });
  });
});
