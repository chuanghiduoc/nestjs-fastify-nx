import { describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import type { Logger } from 'nestjs-pino';
import type { BetterAuthInstance } from '@nestjs-fastify-nx/infra/auth';
import { createBetterAuthRouteHandler } from './better-auth-route-handler';

vi.mock('@sentry/nestjs', () => ({ captureException: vi.fn() }));

async function callHangingAuth(method: 'GET' | 'POST') {
  const app = Fastify();
  const auth = { handler: () => new Promise<Response>(() => undefined) };
  app.all(
    '/api/auth/*',
    createBetterAuthRouteHandler(auth as unknown as BetterAuthInstance, {
      timeoutMs: 20,
      logger: { error: vi.fn(), warn: vi.fn() } as unknown as Logger,
      settleAuthAttempt: vi.fn(),
    }),
  );
  const response = await app.inject({ method, url: '/api/auth/organization/create' });
  await app.close();
  return response;
}

describe('createBetterAuthRouteHandler watchdog', () => {
  it('asks the client to retry a read that did not finish in time', async () => {
    const response = await callHangingAuth('GET');

    expect(response.statusCode).toBe(503);
    expect(response.headers['retry-after']).toBeDefined();
  });

  it('reports an unknown outcome instead of asking for a retry of a write', async () => {
    const response = await callHangingAuth('POST');

    expect(response.statusCode).toBe(503);
    expect(response.headers['retry-after']).toBeUndefined();
    expect(response.json().detail).toContain('can still complete');
  });
});
