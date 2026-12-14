import { describe, expect, it } from 'vitest';
import { APIError, createAuthEndpoint } from 'better-auth/api';
import { authMutation, commitDeletionProtocolOutcome } from './auth-mutation-transaction';

const base = 'https://api.example.test/api/auth';

describe('authMutation', () => {
  it('includes invitation confirmation and the account deletion callback', async () => {
    await expect(
      authMutation(new Request(base + '/organization/accept-invitation', { method: 'POST' })),
    ).resolves.toBe('organization');
    await expect(
      authMutation(new Request(base + '/delete-user/callback?token=fixture')),
    ).resolves.toBe('deletion');
  });

  it('does not hold a database transaction during the deletion email request', async () => {
    const request = new Request(base + '/delete-user', { method: 'POST', body: '{}' });
    await expect(authMutation(request)).resolves.toBeUndefined();
    await expect(request.json()).resolves.toEqual({});
  });

  it('includes token confirmation without consuming the original request', async () => {
    const body = { token: 'fixture' };
    const request = new Request(base + '/delete-user', {
      method: 'POST',
      body: JSON.stringify(body),
    });
    await expect(authMutation(request)).resolves.toBe('deletion');
    await expect(request.json()).resolves.toEqual(body);
  });
});

describe('commitDeletionProtocolOutcome', () => {
  it('recognizes the redirect thrown by Better Call', async () => {
    const redirect = createAuthEndpoint('/deletion-redirect', { method: 'GET' }, (ctx) =>
      Promise.reject(ctx.redirect('/signed-out')),
    );
    const failure: unknown = await redirect({ method: 'GET' }).catch((error: unknown) => error);

    expect(failure).not.toBeInstanceOf(APIError);
    expect(failure).toMatchObject({ statusCode: 302 });
    await expect(commitDeletionProtocolOutcome(failure)).resolves.toBe(true);
  });

  it('rejects an ordinary Better Auth conflict', async () => {
    await expect(commitDeletionProtocolOutcome(new APIError('CONFLICT'))).resolves.toBe(false);
  });

  it('recognizes a protocol response that consumes the invalid token', async () => {
    const response = Response.json({ code: 'INVALID_TOKEN' }, { status: 404 });
    await expect(commitDeletionProtocolOutcome(response)).resolves.toBe(true);
    await expect(response.json()).resolves.toEqual({ code: 'INVALID_TOKEN' });
  });
});
