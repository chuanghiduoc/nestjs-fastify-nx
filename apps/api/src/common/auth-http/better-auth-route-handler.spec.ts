import { describe, expect, it, vi, type Mock } from 'vitest';
import { captureException } from '@sentry/nestjs';
import Fastify from 'fastify';
import type { Logger } from 'nestjs-pino';
import type { BetterAuthInstance } from '@nestjs-fastify-nx/infra/auth';
import { KnownDevices } from './known-devices';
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
      knownDevices: new KnownDevices('secret', false),
    }),
  );
  const response = await app.inject({ method, url: '/api/auth/organization/create' });
  await app.close();
  return response;
}

function authWhoseHandlerEndsWhen(pending: Promise<void>, outcome: 'finished' | 'failed') {
  return {
    handler: async () => {
      await pending;
      if (outcome === 'failed') throw new Error('late failure');
      return Response.json({ ok: true });
    },
  };
}

async function callLateAuth(outcome: 'finished' | 'failed'): Promise<{ warn: Mock }> {
  const app = Fastify();
  const warn = vi.fn();
  let endHandler!: () => void;
  const handlerEnded = new Promise<void>((resolve) => {
    endHandler = resolve;
  });
  app.all(
    '/api/auth/*',
    createBetterAuthRouteHandler(
      authWhoseHandlerEndsWhen(handlerEnded, outcome) as unknown as BetterAuthInstance,
      {
        timeoutMs: 20,
        logger: { error: vi.fn(), warn } as unknown as Logger,
        settleAuthAttempt: vi.fn(),
        knownDevices: new KnownDevices('secret', false),
      },
    ),
  );
  const address = await app.listen({ port: 0, host: '127.0.0.1' });
  try {
    const response = await fetch(`${address}/api/auth/sign-in`, { method: 'POST' });
    expect(response.status).toBe(503);
    await response.text();
    expect(warn).not.toHaveBeenCalled();

    endHandler();
    await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(1));
  } finally {
    await app.close();
  }
  return { warn };
}

describe('createBetterAuthRouteHandler watchdog', () => {
  it('writes the response of a handler that finishes in time', async () => {
    const app = Fastify();
    app.all(
      '/api/auth/*',
      createBetterAuthRouteHandler(
        { handler: async () => Response.json({ ok: true }) } as unknown as BetterAuthInstance,
        {
          timeoutMs: 20,
          logger: { error: vi.fn(), warn: vi.fn() } as unknown as Logger,
          settleAuthAttempt: vi.fn(),
          knownDevices: new KnownDevices('secret', false),
        },
      ),
    );

    const response = await app.inject({ method: 'POST', url: '/api/auth/sign-in' });
    await app.close();

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ ok: true });
  });

  it('asks the client to retry a read that did not finish in time', async () => {
    const response = await callHangingAuth('GET');

    expect(response.statusCode).toBe(503);
    expect(response.headers['retry-after']).toBeDefined();
  });

  it('sends no error to Sentry when the handler only finishes after the watchdog', async () => {
    vi.mocked(captureException).mockClear();
    const { warn } = await callLateAuth('finished');

    const reported = vi
      .mocked(captureException)
      .mock.calls.map(([error]) => (error as Error).message);

    expect(reported).toEqual([expect.stringContaining('BETTER_AUTH_HANDLER_TIMEOUT')]);
    expect(warn.mock.calls.map(([, message]) => message)).toContain(
      'Better Auth handler finished after the 20ms watchdog fired',
    );
  });

  it('sends a handler that fails after the watchdog to Sentry', async () => {
    vi.mocked(captureException).mockClear();
    await callLateAuth('failed');

    const late = vi.mocked(captureException).mock.calls.filter(([error]) => {
      return (error as Error).message === 'late failure';
    });

    expect(late).toEqual([
      [expect.objectContaining({ message: 'late failure' }), expect.anything()],
    ]);
  });

  it('reports an unknown outcome instead of asking for a retry of a write', async () => {
    const response = await callHangingAuth('POST');

    expect(response.statusCode).toBe(503);
    expect(response.headers['retry-after']).toBeUndefined();
    expect(response.json().detail).toContain('can still complete');
  });
});

describe('the known device cookie', () => {
  it.each([
    { sent: 'known_device=a.b', seen: null },
    { sent: 'theme=dark; known_device=a.b; lang=vi', seen: 'theme=dark; lang=vi' },
  ])('is removed from "$sent" before Better Auth reads it', async ({ sent, seen }) => {
    const app = Fastify();
    const handler = async (req: Request) => Response.json({ cookie: req.headers.get('cookie') });
    app.all(
      '/api/auth/*',
      createBetterAuthRouteHandler({ handler } as unknown as BetterAuthInstance, {
        timeoutMs: 1_000,
        logger: { error: vi.fn(), warn: vi.fn() } as unknown as Logger,
        settleAuthAttempt: vi.fn(),
        knownDevices: new KnownDevices('secret', false),
      }),
    );

    const response = await app.inject({
      method: 'POST',
      url: '/api/auth/sign-in/email',
      headers: { cookie: sent },
    });
    await app.close();

    expect(response.json()).toEqual({ cookie: seen });
  });
});
