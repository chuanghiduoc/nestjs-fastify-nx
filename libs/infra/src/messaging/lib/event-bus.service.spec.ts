import { describe, expect, it, vi } from 'vitest';
import type { EventEmitter2 } from '@nestjs/event-emitter';
import type { PrismaService } from '@nestjs-fastify-nx/infra/database';
import { ERROR_CODES } from '@nestjs-fastify-nx/contracts';
import { DomainException } from '@nestjs-fastify-nx/core';
import type { DomainEvent } from '@nestjs-fastify-nx/core';
import { EventBusService } from './event-bus.service';

const event: DomainEvent = {
  eventId: 'event-1',
  eventType: 'users.registered',
  aggregateId: 'user-1',
  occurredAt: new Date('2026-07-14T00:00:00.000Z'),
  payload: {},
};

type Listener = (event: DomainEvent) => unknown;

const ORG_ID = '019dd1a5-9235-70db-8d57-54ef90700001';

function scopeRecorder(): {
  prisma: PrismaService;
  scopes: string[];
  current: () => string | undefined;
} {
  const scopes: string[] = [];
  let active: string | undefined;
  const within = async <R>(scope: string, fn: () => Promise<R>): Promise<R> => {
    scopes.push(scope);
    active = scope;
    try {
      return await fn();
    } finally {
      active = undefined;
    }
  };
  const prisma = {
    runInOrganization: <R>(organizationId: string, fn: () => Promise<R>) =>
      within(organizationId, fn),
    runAsSystem: <R>(fn: () => Promise<R>) => within('system', fn),
  } as unknown as PrismaService;
  return { prisma, scopes, current: () => active };
}

function busWith(listeners: Listener[]): {
  bus: EventBusService;
  emitter: { listeners: ReturnType<typeof vi.fn> };
  scopes: string[];
  currentScope: () => string | undefined;
} {
  const emitter = { listeners: vi.fn().mockReturnValue(listeners) };
  const { prisma, scopes, current } = scopeRecorder();
  return {
    bus: new EventBusService(emitter as unknown as EventEmitter2, prisma),
    emitter,
    scopes,
    currentScope: current,
  };
}

function refusal(): DomainException {
  return new DomainException({
    kind: 'malformed',
    code: ERROR_CODES.BUSINESS_RULE_VIOLATION,
    title: 'Invalid domain event',
    violations: [{ path: 'payload', code: ERROR_CODES.BUSINESS_RULE_VIOLATION, message: 'no' }],
  });
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe('EventBusService', () => {
  it('runs the listeners inside the organization of the event', async () => {
    const seen: (string | undefined)[] = [];
    const { bus, scopes, currentScope } = busWith([
      () => {
        seen.push(currentScope());
      },
    ]);

    await bus.publish({ ...event, organizationId: ORG_ID });

    expect(scopes).toEqual([ORG_ID]);
    expect(seen).toEqual([ORG_ID]);
  });

  it.each([undefined, null])(
    'runs the listeners of an event whose organization is %j as system work',
    async (organizationId) => {
      const seen: (string | undefined)[] = [];
      const { bus, scopes, currentScope } = busWith([
        () => {
          seen.push(currentScope());
        },
      ]);

      await bus.publish({ ...event, organizationId });

      expect(scopes).toEqual(['system']);
      expect(seen).toEqual(['system']);
    },
  );

  it('rejects an event that has no registered listener as a retryable failure', async () => {
    const { bus } = busWith([]);

    const error = await bus.publish(event).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(DomainException);
    expect((error as Error).message).toContain(
      'No listener registered for domain event "users.registered"',
    );
  });

  it('propagates a listener that throws synchronously', async () => {
    const { bus } = busWith([
      () => {
        throw new Error('sync failure');
      },
    ]);

    await expect(bus.publish(event)).rejects.toThrow('sync failure');
  });

  it('reports the failure that can recover when another listener refuses the event forever', async () => {
    const lostConnection = new Error('connection reset');
    const { bus } = busWith([
      () => Promise.reject(refusal()),
      () => Promise.reject(lostConnection),
    ]);

    await expect(bus.publish(event)).rejects.toBe(lostConnection);
  });

  it('does not settle while another listener is still running after one rejects', async () => {
    const slow = deferred();
    const { bus } = busWith([
      vi.fn().mockRejectedValue(new Error('fast failure')),
      () => slow.promise,
    ]);
    let settled = false;

    const publish = bus.publish(event).finally(() => {
      settled = true;
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(settled).toBe(false);

    slow.resolve();
    await expect(publish).rejects.toThrow('fast failure');
  });
});
