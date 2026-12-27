import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { HttpException, type CallHandler, type ExecutionContext } from '@nestjs/common';
import { HEADERS_METADATA } from '@nestjs/common/constants';
import type { ConfigService } from '@nestjs/config';
import type { Reflector } from '@nestjs/core';
import { firstValueFrom, Observable, of, Subject, throwError } from 'rxjs';
import { delay } from 'rxjs/operators';
import type { EnvConfig } from '../../config/env.validation';
import { TimeoutInterceptor, subscribeWithLateCapture } from './timeout.interceptor';

function makeContext(type: 'http' | 'ws', request?: unknown): ExecutionContext {
  return {
    getType: () => type,
    getHandler: () => (): undefined => undefined,
    switchToHttp: () => ({ getRequest: () => request ?? { method: 'GET', headers: {} } }),
  } as unknown as ExecutionContext;
}

function makeInterceptor(
  timeoutMs: number,
  headers?: { name: string; value: string }[],
): TimeoutInterceptor {
  const config = { get: () => timeoutMs } as unknown as ConfigService<EnvConfig, true>;
  const reflector = {
    get: (key: unknown) => (key === HEADERS_METADATA ? headers : undefined),
  } as unknown as Reflector;
  return new TimeoutInterceptor(config, reflector);
}

function handlerEmitting(value: unknown, afterMs = 0): CallHandler {
  return {
    handle: () => (afterMs > 0 ? of(value).pipe(delay(afterMs)) : of(value)),
  } as unknown as CallHandler;
}

// Everything here is driven by the clock, and the late-capture window is exactly as long as the
// timeout budget — so on a loaded CI runner a real-timer test can lose the race against the very
// window it is asserting on. Virtual time makes the ordering exact instead of probable.
// `advanceTimersByTimeAsync` is what lets the promise chains between timers settle.
const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);

describe('TimeoutInterceptor', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('passes a fast handler through untouched', async () => {
    const interceptor = makeInterceptor(1000);
    const result = await firstValueFrom(
      interceptor.intercept(makeContext('http'), handlerEmitting('ok')),
    );
    expect(result).toBe('ok');
  });

  it('throws a 504 request_timeout when the handler exceeds the budget', async () => {
    const interceptor = makeInterceptor(10);
    const settled = firstValueFrom(
      interceptor.intercept(makeContext('http'), handlerEmitting('late', 50)),
    ).then(
      () => expect.unreachable('handler should have timed out'),
      (err: unknown) => err,
    );

    await advance(10);

    const err = await settled;
    expect(err).toBeInstanceOf(HttpException);
    const exception = err as HttpException;
    expect(exception.getStatus()).toBe(504);
    expect((exception.getResponse() as { code: string }).code).toBe('request_timeout');
  });

  it('does not apply to WebSocket contexts', async () => {
    const interceptor = makeInterceptor(10);
    const settled = firstValueFrom(
      interceptor.intercept(makeContext('ws'), handlerEmitting('late', 50)),
    );

    await advance(50);

    expect(await settled).toBe('late');
  });

  it('is disabled when the timeout is 0', async () => {
    const interceptor = makeInterceptor(0);
    const settled = firstValueFrom(
      interceptor.intercept(makeContext('http'), handlerEmitting('late', 50)),
    );

    await advance(50);

    expect(await settled).toBe('late');
  });

  it('lets non-timeout errors propagate unchanged', async () => {
    const interceptor = makeInterceptor(1000);
    const boom = new Error('boom');
    const handler = { handle: () => throwError(() => boom) } as unknown as CallHandler;
    await expect(firstValueFrom(interceptor.intercept(makeContext('http'), handler))).rejects.toBe(
      boom,
    );
  });

  describe('idempotent request late-completion', () => {
    it('captures when a downstream interceptor acquires the context after timeout setup', async () => {
      const completeLate = vi.fn().mockResolvedValue(undefined);
      const request: {
        method: string;
        headers: Record<string, string>;
        idempotency?: { completeLate: typeof completeLate };
      } = {
        method: 'POST',
        headers: { 'idempotency-key': 'key' },
      };
      const subject = new Subject<unknown>();
      const interceptor = makeInterceptor(50);
      const settled = firstValueFrom(
        interceptor.intercept(makeContext('http', request), {
          handle: () => {
            request.idempotency = { completeLate };
            return subject.asObservable();
          },
        }),
      ).catch((error: unknown) => error);
      await advance(50);
      expect(await settled).toBeInstanceOf(HttpException);
      subject.next('late-result');
      subject.complete();
      await advance(0);
      expect(completeLate).toHaveBeenCalledWith(201, 'late-result', undefined);
    });
    it('records the late 2xx completion after the 504 so a retry can replay it', async () => {
      const completeLate = vi.fn().mockResolvedValue(undefined);
      const request = { method: 'POST', idempotency: { completeLate } };
      const subject = new Subject<unknown>();
      const handler = { handle: () => subject.asObservable() } as unknown as CallHandler;
      // 50ms budget → the source stays subscribed for a ~50ms window after the 504 (late-capture
      // safety-net), so emitting right after the 504 lands well inside it.
      const interceptor = makeInterceptor(50);

      const settled = firstValueFrom(
        interceptor.intercept(makeContext('http', request), handler),
      ).catch((e: unknown) => e);

      await advance(50); // the 504 fires here

      const err = await settled;
      expect(err).toBeInstanceOf(HttpException);
      expect((err as HttpException).getStatus()).toBe(504);
      expect(completeLate).not.toHaveBeenCalled();

      // Handler finishes AFTER the 504 — must be recorded with the POST default status (201) and no
      // explicit content type (defaults to application/json inside completeLate).
      subject.next('late-result');
      subject.complete();
      await advance(0);
      expect(completeLate).toHaveBeenCalledWith(201, 'late-result', undefined);
    });

    it("replays with the handler's @Header content-type for a late completion", async () => {
      const completeLate = vi.fn().mockResolvedValue(undefined);
      const request = { method: 'POST', idempotency: { completeLate } };
      const subject = new Subject<unknown>();
      const handler = { handle: () => subject.asObservable() } as unknown as CallHandler;
      const interceptor = makeInterceptor(50, [{ name: 'Content-Type', value: 'text/csv' }]);

      const settled = firstValueFrom(
        interceptor.intercept(makeContext('http', request), handler),
      ).catch((e: unknown) => e);

      await advance(50);
      await settled;

      subject.next('a,b,c');
      subject.complete();
      await advance(0);
      expect(completeLate).toHaveBeenCalledWith(201, 'a,b,c', 'text/csv');
    });

    it('does not call completeLate when the idempotent handler finishes in time', async () => {
      const completeLate = vi.fn();
      const request = { method: 'POST', idempotency: { completeLate } };
      const interceptor = makeInterceptor(1000);

      const result = await firstValueFrom(
        interceptor.intercept(makeContext('http', request), handlerEmitting('ok')),
      );

      expect(result).toBe('ok');
      expect(completeLate).not.toHaveBeenCalled();
    });
  });

  describe('subscribeWithLateCapture', () => {
    interface Harness {
      next: (v: unknown) => void;
      error: (e: unknown) => void;
      complete: () => void;
      received: unknown[];
      errors: unknown[];
      completed: boolean;
    }

    function run(timeoutMs: number): Harness & { source: Subject<unknown> } {
      const source = new Subject<unknown>();
      const harness: Harness = {
        received: [],
        errors: [],
        completed: false,
        next: (value) => void harness.received.push(value),
        error: (err) => void harness.errors.push(err),
        complete: () => {
          harness.completed = true;
        },
      };
      new Observable((subscriber) =>
        subscribeWithLateCapture(source, subscriber, timeoutMs, {
          timeoutError: () => 'TIMEOUT',
          onLateValue: (value) => harness.received.push(`late:${String(value)}`),
        }),
      ).subscribe(harness);
      return Object.assign(harness, { source });
    }

    it('mirrors values before the budget lapses without touching onLateValue', () => {
      const h = run(30);
      h.source.next('a');
      expect(h.received).toEqual(['a']);
    });

    it('hands the subscriber exactly one timeout error, then feeds a late value to the hook', async () => {
      const h = run(10);

      await advance(10); // budget lapses: the 504 goes out and the late window opens
      expect(h.errors).toEqual(['TIMEOUT']);

      // Still inside the late window — the source has not been torn down, so the value is captured
      // rather than delivered to the (already errored) subscriber.
      h.source.next('x');
      expect(h.received).toEqual(['late:x']);
    });

    it('stops capturing after the late window elapses', async () => {
      const h = run(10);

      await advance(10); // budget lapses
      await advance(10); // late window lapses and the source is unsubscribed

      h.source.next('too-late');
      expect(h.errors).toEqual(['TIMEOUT']);
      expect(h.received).toEqual([]);
    });

    it('ignores a late error after the 504', async () => {
      const h = run(10);

      await advance(10);

      expect(() => h.source.error(new Error('boom'))).not.toThrow();
      expect(h.received).toEqual([]);
    });
  });
});
