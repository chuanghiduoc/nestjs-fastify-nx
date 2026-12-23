import { describe, it, expect, beforeEach, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import fastifyCookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import type Redis from 'ioredis';
import type { ExecutionContext, NestInterceptor } from '@nestjs/common';
import { lastValueFrom, of } from 'rxjs';
import { IDEMPOTENT_REPLAY, IdempotentReplay } from '@nestjs-fastify-nx/contracts';
import { registerIdempotency, serializeReplayBody } from './register-idempotency';

// Minimal in-memory stand-in for the two ioredis commands the store uses. This is NOT a database
// mock (the repo's no-mock rule targets Prisma/Postgres integration tests) — it is a deterministic
// double for exercising the plugin's control flow without a Redis container in a unit spec.
class FakeRedis {
  private readonly store = new Map<string, { value: string; expireAt: number }>();

  async set(key: string, value: string, _px: 'PX', ttlMs: number, nx?: 'NX'): Promise<'OK' | null> {
    this.gc();
    if (nx === 'NX' && this.store.has(key)) return null;
    this.store.set(key, { value, expireAt: Date.now() + ttlMs });
    return 'OK';
  }

  async get(key: string): Promise<string | null> {
    this.gc();
    return this.store.get(key)?.value ?? null;
  }

  async del(key: string): Promise<number> {
    return this.store.delete(key) ? 1 : 0;
  }

  async eval(_script: string, _numKeys: number, key: string, ...args: string[]): Promise<number> {
    this.gc();
    const current = this.store.get(key);
    if (!current) return 0;
    const record = JSON.parse(current.value) as { state: string; ownerToken?: string };
    if (record.state !== 'pending' || record.ownerToken !== args[0]) return 0;

    if (args.length === 2) {
      const expireAt = Date.now() + Number(args[1]);
      if (expireAt >= current.expireAt) return 0;
      this.store.set(key, { ...current, expireAt });
      return 1;
    }
    if (args.length >= 3) {
      this.store.set(key, { value: args[1], expireAt: Date.now() + Number(args[2]) });
      return 1;
    }
    return this.del(key);
  }

  private gc(): void {
    const now = Date.now();
    for (const [key, entry] of this.store) {
      if (entry.expireAt <= now) this.store.delete(key);
    }
  }
}

const LOCK_TTL_SECONDS = 60;
const PNG = Buffer.from('89504e470d0a1a0a0000000000000000', 'hex');
const KEY_HEADER = { 'idempotency-key': 'key-1', 'content-type': 'application/json' };

class RouteHandlers {
  replayed(): string {
    return 'replayed';
  }

  @IdempotentReplay(IDEMPOTENT_REPLAY.WITHHELD)
  issuesSecret(): string {
    return 'secret';
  }

  @IdempotentReplay(IDEMPOTENT_REPLAY.DISABLED)
  issuesGrant(): string {
    return 'grant';
  }
}

const HANDLERS: Readonly<Record<string, () => string>> = {
  '/api/v1/one-time-secrets': RouteHandlers.prototype.issuesSecret,
  '/api/v1/expiring-grants': RouteHandlers.prototype.issuesGrant,
};

interface AppSetup {
  app: FastifyInstance;
  callCount: () => number;
  errors: string[];
}

// Supplies verified identities at the interceptor boundary; Nest E2E covers real guards.
function installTestInterceptor(app: FastifyInstance, interceptor: NestInterceptor): void {
  app.addHook('preHandler', async (req, reply) => {
    const identity = req as typeof req & { user?: object; apiKey?: object };
    if (!req.headers['x-test-anonymous']) {
      identity.user = {
        sessionId: req.headers['x-test-session-id'] ?? 'session-1',
        userId: 'user-1',
        organizationId: req.headers['x-test-organization-id'] ?? 'org-1',
      };
      if (req.headers['x-test-api-key-id']) {
        identity.apiKey = { apiKeyId: req.headers['x-test-api-key-id'], organizationId: 'org-1' };
      }
    }
    const context = {
      getType: () => 'http',
      getHandler: () => HANDLERS[req.routeOptions.url ?? ''] ?? RouteHandlers.prototype.replayed,
      switchToHttp: () => ({ getRequest: () => req, getResponse: () => reply }),
    } as unknown as ExecutionContext;
    await lastValueFrom(await interceptor.intercept(context, { handle: () => of(undefined) }));
  });
}

async function buildApp(redis: Redis): Promise<AppSetup> {
  const errors: string[] = [];
  let calls = 0;
  const app = Fastify({ routerOptions: { ignoreTrailingSlash: true } });
  await app.register(fastifyCookie);
  await app.register(multipart);

  app.post('/api/v1/echo', async (req) => {
    calls += 1;
    return { calls, echoed: req.body };
  });
  app.post('/api/v1/one-time-secrets', async () => {
    calls += 1;
    return { calls, secret: `plaintext-${calls}` };
  });
  app.post('/api/v1/expiring-grants', async () => {
    calls += 1;
    return { calls };
  });
  app.get('/api/v1/echo', async () => {
    calls += 1;
    return { calls };
  });
  app.post('/api/v1/fail', async (_req, reply) => {
    calls += 1;
    return reply.status(500).send({ calls, failed: true });
  });
  app.post('/api/v1/reject', async (_req, reply) => {
    calls += 1;
    return reply.status(422).send({ calls, rejected: true });
  });
  app.post('/api/v1/timeout', async (_req, reply) => {
    calls += 1;
    return reply.status(504).send({ calls, timeout: true });
  });
  app.post('/api/v1/nocontent', async (_req, reply) => {
    calls += 1;
    return reply.status(204).send();
  });
  app.post('/api/v1/binary', async (_req, reply) => {
    calls += 1;
    return reply
      .status(200)
      .header('content-type', 'application/octet-stream')
      .send(Buffer.from('binary-payload'));
  });

  installTestInterceptor(
    app,
    registerIdempotency(app, {
      redis,
      ttlSeconds: 3600,
      lockTtlSeconds: LOCK_TTL_SECONDS,
      onError: (message) => errors.push(message),
    }),
  );

  await app.ready();
  return { app, callCount: () => calls, errors };
}

describe('registerIdempotency', () => {
  let redis: Redis;

  beforeEach(() => {
    redis = new FakeRedis() as unknown as Redis;
  });

  it('replays the first response for a repeated key and runs the handler once', async () => {
    const { app, callCount } = await buildApp(redis);

    const first = await app.inject({
      method: 'POST',
      url: '/api/v1/echo',
      headers: KEY_HEADER,
      payload: { a: 1 },
    });
    const second = await app.inject({
      method: 'POST',
      url: '/api/v1/echo',
      headers: KEY_HEADER,
      payload: { a: 1 },
    });

    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(200);
    expect(second.payload).toBe(first.payload);
    expect(first.headers['idempotent-replayed']).toBeUndefined();
    expect(second.headers['idempotent-replayed']).toBe('true');
    expect(second.headers['x-request-id']).toMatch(/^[a-f0-9]{32}$/);
    expect(second.headers['x-correlation-id']).toBe(second.headers['x-request-id']);
    expect(callCount()).toBe(1);
  });

  it('completes and replays a 2xx that has no body, running the handler once', async () => {
    const { app, callCount } = await buildApp(redis);

    const first = await app.inject({
      method: 'POST',
      url: '/api/v1/nocontent',
      headers: KEY_HEADER,
      payload: { a: 1 },
    });
    const second = await app.inject({
      method: 'POST',
      url: '/api/v1/nocontent',
      headers: KEY_HEADER,
      payload: { a: 1 },
    });

    expect(first.statusCode).toBe(204);
    expect(second.statusCode).toBe(204);
    expect(second.headers['idempotent-replayed']).toBe('true');
    expect(callCount()).toBe(1);
  });

  it('keeps the key pending for a 2xx body it cannot replay, so a duplicate conflicts instead of re-running', async () => {
    const { app, callCount, errors } = await buildApp(redis);

    const first = await app.inject({
      method: 'POST',
      url: '/api/v1/binary',
      headers: KEY_HEADER,
      payload: { a: 1 },
    });
    const second = await app.inject({
      method: 'POST',
      url: '/api/v1/binary',
      headers: KEY_HEADER,
      payload: { a: 1 },
    });

    expect(first.statusCode).toBe(200);
    // 409, not a second execution: releasing the lock here would let the mutation run twice.
    expect(second.statusCode).toBe(409);
    expect(callCount()).toBe(1);
    expect(errors.some((e) => e.includes('cannot replay'))).toBe(true);
  });

  it('treats JSON objects with different key order as the same payload', async () => {
    const { app, callCount } = await buildApp(redis);

    const first = await app.inject({
      method: 'POST',
      url: '/api/v1/echo',
      headers: KEY_HEADER,
      payload: { outer: { a: 1, b: 2 }, items: [{ x: 1, y: 2 }] },
    });
    const second = await app.inject({
      method: 'POST',
      url: '/api/v1/echo',
      headers: KEY_HEADER,
      payload: { items: [{ y: 2, x: 1 }], outer: { b: 2, a: 1 } },
    });

    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(200);
    expect(second.headers['idempotent-replayed']).toBe('true');
    expect(callCount()).toBe(1);
  });

  it.each(['x-test-session-id', 'x-test-api-key-id', 'x-test-organization-id'])(
    'separates verified principals by %s',
    async (header) => {
      const { app, callCount } = await buildApp(redis);
      const first = await app.inject({
        method: 'POST',
        url: '/api/v1/echo',
        headers: { ...KEY_HEADER, [header]: 'a' },
        payload: { a: 1 },
      });
      const second = await app.inject({
        method: 'POST',
        url: '/api/v1/echo',
        headers: { ...KEY_HEADER, [header]: 'b' },
        payload: { a: 1 },
      });
      expect(first.statusCode).toBe(200);
      expect(second.statusCode).toBe(200);
      expect(second.headers['idempotent-replayed']).toBeUndefined();
      expect(callCount()).toBe(2);
    },
  );

  it('ignores unverified credentials when determining the authenticated scope', async () => {
    const { app, callCount } = await buildApp(redis);
    await app.inject({
      method: 'POST',
      url: '/api/v1/echo',
      headers: {
        ...KEY_HEADER,
        cookie: 'better-auth.session_token=forged-a',
        authorization: 'Bearer a',
      },
      payload: {},
    });
    const replay = await app.inject({
      method: 'POST',
      url: '/api/v1/echo',
      headers: {
        ...KEY_HEADER,
        cookie: 'better-auth.session_token=forged-b',
        authorization: 'Bearer b',
      },
      payload: {},
    });
    expect(replay.headers['idempotent-replayed']).toBe('true');
    expect(callCount()).toBe(1);
  });

  it('does not cache anonymous writes even with credential-shaped headers', async () => {
    const { app, callCount } = await buildApp(redis);
    const headers = {
      ...KEY_HEADER,
      'x-test-anonymous': 'true',
      cookie: 'better-auth.session_token=forged',
    };
    await app.inject({ method: 'POST', url: '/api/v1/echo', headers, payload: {} });
    const second = await app.inject({ method: 'POST', url: '/api/v1/echo', headers, payload: {} });
    expect(second.headers['idempotent-replayed']).toBeUndefined();
    expect(callCount()).toBe(2);
  });

  it('keeps the lock on 504 because timed-out handler work may still be running', async () => {
    const { app, callCount } = await buildApp(redis);

    const first = await app.inject({
      method: 'POST',
      url: '/api/v1/timeout',
      headers: KEY_HEADER,
      payload: { a: 1 },
    });
    const second = await app.inject({
      method: 'POST',
      url: '/api/v1/timeout',
      headers: KEY_HEADER,
      payload: { a: 1 },
    });

    expect(first.statusCode).toBe(504);
    expect(second.statusCode).toBe(409);
    expect(second.json().code).toBe('idempotency_key_conflict');
    expect(callCount()).toBe(1);
  });

  it('drops the context and frees the key when the reply went out before the lock arrived', async () => {
    const app = Fastify();
    const interceptor = registerIdempotency(app, { redis, ttlSeconds: 3600, lockTtlSeconds: 60 });
    const request = {
      method: 'POST',
      url: '/api/v1/echo',
      headers: KEY_HEADER,
      body: { a: 1 },
      raw: {},
      user: { sessionId: 'session-1', userId: 'user-1', organizationId: 'org-1' },
    };
    const context = {
      getType: () => 'http',
      getHandler: () => RouteHandlers.prototype.replayed,
      switchToHttp: () => ({ getRequest: () => request, getResponse: () => ({ sent: true }) }),
    } as unknown as ExecutionContext;
    const handle = vi.fn(() => of('ran'));
    const release = vi.spyOn(redis, 'eval');

    await lastValueFrom(await interceptor.intercept(context, { handle }));

    expect(handle).not.toHaveBeenCalled();
    expect(request).toHaveProperty('idempotency', undefined);
    expect(release).toHaveBeenCalledOnce();
  });

  it('ignores safe methods even when a key is present', async () => {
    const { app, callCount } = await buildApp(redis);

    await app.inject({ method: 'GET', url: '/api/v1/echo', headers: KEY_HEADER });
    await app.inject({ method: 'GET', url: '/api/v1/echo', headers: KEY_HEADER });

    expect(callCount()).toBe(2);
  });

  it('returns 409 while an identical request is still in flight', async () => {
    const errors: string[] = [];
    let release!: () => void;
    let markStarted!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const app = Fastify();
    await app.register(fastifyCookie);
    app.post('/api/v1/slow', async () => {
      markStarted();
      await gate;
      return { ok: true };
    });
    installTestInterceptor(
      app,
      registerIdempotency(app, {
        redis,
        ttlSeconds: 3600,
        lockTtlSeconds: 60,
        onError: (message) => errors.push(message),
      }),
    );
    await app.ready();

    const inFlight = app.inject({
      method: 'POST',
      url: '/api/v1/slow',
      headers: KEY_HEADER,
      payload: {},
    });
    await started;

    const conflict = await app.inject({
      method: 'POST',
      url: '/api/v1/slow',
      headers: KEY_HEADER,
      payload: {},
    });
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json().code).toBe('idempotency_key_conflict');

    release();
    const done = await inFlight;
    expect(done.statusCode).toBe(200);
  });

  it('releases the lock on a 4xx so the client may retry', async () => {
    const { app, callCount } = await buildApp(redis);

    const first = await app.inject({
      method: 'POST',
      url: '/api/v1/reject',
      headers: KEY_HEADER,
      payload: { a: 1 },
    });
    const second = await app.inject({
      method: 'POST',
      url: '/api/v1/reject',
      headers: KEY_HEADER,
      payload: { a: 1 },
    });

    expect(first.statusCode).toBe(422);
    expect(second.statusCode).toBe(422);
    expect(second.headers['idempotent-replayed']).toBeUndefined();
    expect(callCount()).toBe(2);
  });

  it('keeps the lock on a 500 because the mutation may already have committed', async () => {
    const { app, callCount } = await buildApp(redis);

    const first = await app.inject({
      method: 'POST',
      url: '/api/v1/fail',
      headers: KEY_HEADER,
      payload: { a: 1 },
    });
    const second = await app.inject({
      method: 'POST',
      url: '/api/v1/fail',
      headers: KEY_HEADER,
      payload: { a: 1 },
    });

    expect(first.statusCode).toBe(500);
    expect(second.statusCode).toBe(409);
    expect(second.json().code).toBe('idempotency_key_conflict');
    expect(callCount()).toBe(1);
  });

  it('frees the key of a failed upload after the lock time, not after the upload time', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const { app, callCount } = await buildApp(redis);
      const form = new FormData();
      form.append('file', new Blob([PNG], { type: 'image/png' }), 'image.png');
      const upload = () =>
        app.inject({
          method: 'POST',
          url: '/api/v1/fail',
          headers: { 'idempotency-key': 'key-1' },
          payload: form,
        });

      expect((await upload()).statusCode).toBe(500);
      vi.setSystemTime(Date.now() + (LOCK_TTL_SECONDS - 1) * 1000);
      expect((await upload()).statusCode).toBe(409);
      vi.setSystemTime(Date.now() + 2000);
      expect((await upload()).statusCode).toBe(500);
      expect(callCount()).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('runs a route again when its response can expire before the record does', async () => {
    const { app } = await buildApp(redis);
    const send = () =>
      app.inject({
        method: 'POST',
        url: '/api/v1/expiring-grants',
        headers: KEY_HEADER,
        payload: { contentType: 'image/png' },
      });

    expect((await send()).json()).toEqual({ calls: 1 });
    const second = await send();
    expect(second.json()).toEqual({ calls: 2 });
    expect(second.headers['idempotent-replayed']).toBeUndefined();
  });

  it.each([
    '/api/v1/one-time-secrets',
    '/api/v1/one-time-secrets/',
    '/api/v1/one-time-secrets?x=1',
  ])('never stores or replays the one-shot credential returned by POST %s', async (url) => {
    const { app, callCount, errors } = await buildApp(redis);

    const first = await app.inject({ method: 'POST', url, headers: KEY_HEADER, payload: {} });
    const second = await app.inject({ method: 'POST', url, headers: KEY_HEADER, payload: {} });

    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(409);
    expect(second.json().code).toBe('idempotency_key_consumed');
    expect(second.headers['idempotent-replayed']).toBeUndefined();
    expect(second.body).not.toContain('plaintext-');
    expect(callCount()).toBe(1);
    expect(errors).toEqual([]);
  });

  it('refuses a repeated credential request after the in-flight lock expired', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const { app, callCount } = await buildApp(redis);
      const request = {
        method: 'POST',
        url: '/api/v1/one-time-secrets',
        headers: KEY_HEADER,
        payload: {},
      } as const;

      await app.inject(request);
      vi.setSystemTime(Date.now() + 10 * 60_000);
      const second = await app.inject(request);

      expect(second.statusCode).toBe(409);
      expect(second.json().code).toBe('idempotency_key_consumed');
      expect(callCount()).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('rejects an over-long key with 400', async () => {
    const { app } = await buildApp(redis);
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/echo',
      headers: { 'idempotency-key': 'x'.repeat(256), 'content-type': 'application/json' },
      payload: { a: 1 },
    });

    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe('idempotency_key_invalid');
  });

  it('fails open when Redis errors, letting the write through', async () => {
    const throwingRedis = {
      set: async () => {
        throw new Error('redis down for password=hunter2');
      },
      get: async () => null,
      del: async () => 0,
    } as unknown as Redis;
    const { app, callCount, errors } = await buildApp(throwingRedis);

    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/echo',
      headers: KEY_HEADER,
      payload: { a: 1 },
    });

    expect(res.statusCode).toBe(200);
    expect(callCount()).toBe(1);
    expect(errors.some((message) => message.includes('acquire failed'))).toBe(true);
    expect(errors.join()).not.toContain('hunter2');
  });
});

describe('serializeReplayBody (late-completion capture)', () => {
  it('treats empty/absent bodies as an empty string (matches the onSend path, not "null")', () => {
    expect(serializeReplayBody(undefined)).toBe('');
    expect(serializeReplayBody(null)).toBe('');
  });

  it('passes a string through and JSON-encodes plain objects', () => {
    expect(serializeReplayBody('raw')).toBe('raw');
    expect(serializeReplayBody({ id: 1, name: 'x' })).toBe('{"id":1,"name":"x"}');
    expect(serializeReplayBody(42)).toBe('42');
  });

  it('refuses non-capturable bodies (Buffer / stream) so the record stays pending', () => {
    expect(serializeReplayBody(Buffer.from('bytes'))).toBeUndefined();
    expect(serializeReplayBody({ pipe: () => undefined })).toBeUndefined();
  });

  it('refuses a value that cannot be JSON-serialized (circular)', () => {
    const circular: Record<string, unknown> = {};
    circular['self'] = circular;
    expect(serializeReplayBody(circular)).toBeUndefined();
  });
});
