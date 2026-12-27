import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { rawSqlStub, type StubbedStatement } from '@nestjs-fastify-nx/testing';
import { OutboxRelayService } from './outbox-relay.service';
import type { PrismaService } from '@nestjs-fastify-nx/infra/database';
import type { EventBusService } from './event-bus.service';

interface OutboxRow {
  id: string;
  eventType: string;
  aggregateId: string;
  payload: {
    schemaVersion?: number;
    eventId: string;
    occurredAt: string;
    payload: Record<string, unknown>;
  };
  attempts: number;
}

interface UpdateCall {
  where: { id: string };
  data: Record<string, unknown>;
}

class FakeOutboxRows {
  constructor(
    private readonly db: FakeOutboxDatabase,
    private readonly filters: readonly unknown[] = [],
  ) {}

  where(filter: unknown): FakeOutboxRows {
    return new FakeOutboxRows(this.db, [...this.filters, filter]);
  }

  select(): FakeOutboxRows {
    return this;
  }

  distinct(): FakeOutboxRows {
    return this;
  }

  all(): Promise<{ eventType: string }[]> {
    return Promise.resolve([]);
  }

  aggregate(): Promise<{ total: number }> {
    return this.db.countParked();
  }

  updateAndCount(data: Record<string, unknown>): Promise<number> {
    const [selector] = this.filters as [{ id?: string }];
    if (selector.id === undefined) return this.db.redrive(data);
    this.db.updateCalls.push({ where: { id: selector.id }, data });
    return Promise.resolve(1);
  }
}

class FakeOutboxDatabase {
  readonly updateCalls: UpdateCall[] = [];
  readonly countParked = vi.fn(() => Promise.resolve({ total: 0 }));
  readonly redrive = vi.fn((_data: Record<string, unknown>) => Promise.resolve(0));
  readonly orm = { public: { OutboxEvent: new FakeOutboxRows(this) } };
}

function claimTransaction(claim: (statement: StubbedStatement) => OutboxRow[]) {
  return {
    raw: rawSqlStub(),
    sql: { public: { outbox_events: { columns: {} } } },
    query: (statement: StubbedStatement) => Promise.resolve(claim(statement)),
  };
}

function buildPrisma(opts: { claim: (limit: number) => OutboxRow[] }) {
  const database = new FakeOutboxDatabase();
  const excludedIdsPerClaim: string[][] = [];
  const tx = claimTransaction(({ params }) => {
    const [, excludedIds, batch] = params as [number, string, number];
    excludedIdsPerClaim.push(excludedIds.split(',').filter(Boolean));
    return opts.claim(batch);
  });
  const transaction = vi.fn(<T>(fn: (client: unknown) => Promise<T>) => fn(tx));

  return {
    prisma: { transaction, writeTarget: () => database } as unknown as PrismaService,
    updateCalls: database.updateCalls,
    countMock: database.countParked,
    redriveMock: database.redrive,
    excludedIdsPerClaim,
  };
}

function buildBus(): EventBusService & { publish: ReturnType<typeof vi.fn> } {
  return { publish: vi.fn() } as unknown as EventBusService & {
    publish: ReturnType<typeof vi.fn>;
  };
}

function buildRow(overrides: Partial<OutboxRow> = {}): OutboxRow {
  return {
    id: 'row-1',
    eventType: 'users.registered',
    aggregateId: 'user-1',
    payload: {
      eventId: 'evt-1',
      occurredAt: '2026-04-28T00:00:00.000Z',
      payload: { email: 'a@b.c' },
    },
    attempts: 1,
    ...overrides,
  };
}

describe('OutboxRelayService', () => {
  beforeEach(() => {
    process.env['OUTBOX_POLL_INTERVAL_MS'] = '60000';
    process.env['OUTBOX_BATCH_SIZE'] = '10';
    process.env['OUTBOX_MAX_ATTEMPTS'] = '5';
  });

  afterEach(() => {
    delete process.env['OUTBOX_POLL_INTERVAL_MS'];
    delete process.env['OUTBOX_BATCH_SIZE'];
    delete process.env['OUTBOX_MAX_ATTEMPTS'];
    delete process.env['OUTBOX_DISPATCH_TIMEOUT_MS'];
  });

  it('returns 0 when there is nothing to dispatch', async () => {
    const { prisma, updateCalls } = buildPrisma({ claim: () => [] });
    const bus = buildBus();
    const relay = new OutboxRelayService(prisma, bus);

    expect(await relay.tick()).toBe(0);
    expect(bus.publish).not.toHaveBeenCalled();
    expect(updateCalls).toHaveLength(0);
  });

  it('does not claim rows while this scheduler replica is a follower', async () => {
    const { prisma } = buildPrisma({ claim: () => [buildRow()] });
    const relay = new OutboxRelayService(prisma, buildBus(), { isLeader: () => false });

    expect(await relay.tick()).toBe(0);
    expect(prisma.transaction).not.toHaveBeenCalled();
  });

  it('publishes claimed rows and marks them processed outside the claim transaction', async () => {
    const { prisma, updateCalls } = buildPrisma({ claim: () => [buildRow()] });
    const bus = buildBus();
    const relay = new OutboxRelayService(prisma, bus);

    expect(await relay.tick()).toBe(1);
    expect(bus.publish).toHaveBeenCalledWith({
      eventId: 'evt-1',
      eventType: 'users.registered',
      aggregateId: 'user-1',
      occurredAt: new Date('2026-04-28T00:00:00.000Z'),
      payload: { email: 'a@b.c' },
    });

    // processedAt UPDATE runs outside the claim tx — keep this lookup tight
    // so a long-running listener can't ripple back into row-lock contention.
    expect(updateCalls).toHaveLength(1);
    expect(updateCalls[0].data).toHaveProperty('processedAt');
    expect(updateCalls[0].data['processedAt']).toBeInstanceOf(Date);
    expect(updateCalls[0].where.id).toBe('row-1');
  });

  it('abandons a hung dispatch after the dispatch timeout and records a retryable error', async () => {
    process.env['OUTBOX_DISPATCH_TIMEOUT_MS'] = '20';
    const { prisma, updateCalls } = buildPrisma({ claim: () => [buildRow({ attempts: 2 })] });
    const bus = buildBus();
    bus.publish.mockReturnValue(new Promise(() => undefined));
    const relay = new OutboxRelayService(prisma, bus);

    expect(await relay.tick()).toBe(0);

    expect(updateCalls).toHaveLength(1);
    expect(updateCalls[0].data).toHaveProperty('lastError');
    expect(updateCalls[0].data).not.toHaveProperty('processedAt');
    expect(updateCalls[0].data).not.toHaveProperty('attempts');
  });

  it('does not re-claim a row while its timed-out listener is still running', async () => {
    process.env['OUTBOX_DISPATCH_TIMEOUT_MS'] = '20';
    const { prisma, excludedIdsPerClaim } = buildPrisma({
      claim: () => [buildRow({ attempts: 2 })],
    });
    const bus = buildBus();
    let finishListener: () => void = () => undefined;
    bus.publish.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finishListener = resolve;
      }),
    );
    const relay = new OutboxRelayService(prisma, bus);

    await relay.tick();
    await relay.tick();
    expect(excludedIdsPerClaim).toEqual([[], ['row-1']]);

    finishListener();
    await new Promise((resolve) => setImmediate(resolve));
    await relay.tick();
    expect(excludedIdsPerClaim[2]).toEqual([]);
  });

  it('releases a timed-out row for a later claim when its listener finally rejects', async () => {
    process.env['OUTBOX_DISPATCH_TIMEOUT_MS'] = '20';
    const { prisma, excludedIdsPerClaim } = buildPrisma({ claim: () => [buildRow()] });
    const bus = buildBus();
    let failListener: (err: Error) => void = () => undefined;
    bus.publish.mockReturnValueOnce(
      new Promise<void>((_resolve, reject) => {
        failListener = reject;
      }),
    );
    const relay = new OutboxRelayService(prisma, bus);

    await relay.tick();
    failListener(new Error('late failure'));
    await new Promise((resolve) => setImmediate(resolve));
    await relay.tick();

    expect(excludedIdsPerClaim).toEqual([[], []]);
  });

  it('releases a row whose listener never settles and keeps the newer hold of a later attempt', async () => {
    process.env['OUTBOX_DISPATCH_TIMEOUT_MS'] = '5';
    const { prisma, excludedIdsPerClaim } = buildPrisma({ claim: () => [buildRow()] });
    const bus = buildBus();
    let finishFirst: () => void = () => undefined;
    bus.publish
      .mockReturnValueOnce(
        new Promise<void>((resolve) => {
          finishFirst = resolve;
        }),
      )
      .mockReturnValue(new Promise<void>(() => undefined));
    const relay = new OutboxRelayService(prisma, bus);

    await relay.tick();
    await new Promise((resolve) => setTimeout(resolve, 80));
    await relay.tick();
    finishFirst();
    await new Promise((resolve) => setImmediate(resolve));
    await relay.tick();

    expect(excludedIdsPerClaim).toEqual([[], [], ['row-1']]);
  });

  describe('re-driving rows parked by a schema-version skew', () => {
    it('revives the rows this relay can read before its first claim as leader', async () => {
      const { prisma, redriveMock } = buildPrisma({ claim: () => [] });
      const relay = new OutboxRelayService(prisma, buildBus());

      await relay.tick();

      expect(redriveMock).toHaveBeenCalledWith({
        attempts: 0,
        lastError: null,
        nextAttemptAt: null,
      });
      expect(redriveMock.mock.invocationCallOrder[0]).toBeLessThan(
        vi.mocked(prisma.transaction).mock.invocationCallOrder[0],
      );
    });

    it('leaves parked rows alone at bootstrap and while this replica is a follower', async () => {
      const { prisma, redriveMock } = buildPrisma({ claim: () => [] });
      const relay = new OutboxRelayService(prisma, buildBus(), { isLeader: () => false });

      relay.onApplicationBootstrap();
      await relay.tick();
      await relay.onModuleDestroy();

      expect(redriveMock).not.toHaveBeenCalled();
    });

    it('revives again as soon as this replica regains the lease', async () => {
      let leader = true;
      const { prisma, redriveMock } = buildPrisma({ claim: () => [] });
      const relay = new OutboxRelayService(prisma, buildBus(), { isLeader: () => leader });

      await relay.tick();
      leader = false;
      await relay.tick();
      leader = true;
      await relay.tick();

      expect(redriveMock).toHaveBeenCalledTimes(2);
    });

    it('revives at most once per minute while this replica keeps leading', async () => {
      vi.useFakeTimers();
      try {
        const { prisma, redriveMock } = buildPrisma({ claim: () => [] });
        const relay = new OutboxRelayService(prisma, buildBus());

        await relay.tick();
        await relay.tick();
        expect(redriveMock).toHaveBeenCalledTimes(1);

        await vi.advanceTimersByTimeAsync(60_000);
        await relay.tick();
        expect(redriveMock).toHaveBeenCalledTimes(2);
      } finally {
        vi.useRealTimers();
      }
    });

    it('keeps draining when the revive statement fails', async () => {
      const { prisma, redriveMock } = buildPrisma({ claim: () => [buildRow()] });
      redriveMock.mockRejectedValueOnce(new Error('database unavailable'));
      const relay = new OutboxRelayService(prisma, buildBus());

      expect(await relay.tick()).toBe(1);
    });
  });

  it('skips a row whose schemaVersion is newer than the relay supports and records the error', async () => {
    const { prisma, updateCalls } = buildPrisma({
      claim: () => [
        buildRow({
          payload: {
            schemaVersion: 99,
            eventId: 'evt-1',
            occurredAt: '2026-04-28T00:00:00.000Z',
            payload: { email: 'a@b.c' },
          },
        }),
      ],
    });
    const bus = buildBus();
    const relay = new OutboxRelayService(prisma, bus);

    expect(await relay.tick()).toBe(0);
    // Never dispatched and never marked processed — parkPermanently sets attempts=maxAttempts
    // immediately, so the row surfaces via the stuck-row warning instead of burning retries.
    expect(bus.publish).not.toHaveBeenCalled();
    expect(updateCalls).toHaveLength(1);
    expect(updateCalls[0].data['lastError']).toContain('schemaVersion=99');
    expect(updateCalls[0].data).not.toHaveProperty('processedAt');
  });

  it('dispatches a legacy row with no schemaVersion field (backward-compat: treated as v1)', async () => {
    // Rows written before envelope versioning carry no schemaVersion. They must still
    // dispatch so a rolling upgrade does not strand in-flight events.
    const { prisma } = buildPrisma({
      claim: () => [
        buildRow({
          payload: {
            eventId: 'legacy-1',
            occurredAt: '2026-04-28T00:00:00.000Z',
            payload: { email: 'legacy@b.c' },
          },
        }),
      ],
    });
    const bus = buildBus();
    const relay = new OutboxRelayService(prisma, bus);

    expect(await relay.tick()).toBe(1);
    expect(bus.publish).toHaveBeenCalledWith(
      expect.objectContaining({ eventId: 'legacy-1', eventType: 'users.registered' }),
    );
  });

  it('records a malformed envelope and continues dispatching the rest of the batch', async () => {
    const malformed = buildRow({
      id: 'row-bad',
      payload: null as unknown as OutboxRow['payload'],
    });
    const valid = buildRow({ id: 'row-good' });
    const { prisma, updateCalls } = buildPrisma({ claim: () => [malformed, valid] });
    const bus = buildBus();
    const relay = new OutboxRelayService(prisma, bus);

    expect(await relay.tick()).toBe(1);
    expect(bus.publish).toHaveBeenCalledOnce();
    expect(updateCalls).toHaveLength(2);
    expect(String(updateCalls[0].data['lastError'])).toMatch(/^Invalid outbox payload envelope — /);
    expect(String(updateCalls[0].data['lastError'])).toContain('received null');
    expect(updateCalls[1].data).toHaveProperty('processedAt');
  });

  it('dispatches aggregates concurrently while retaining per-aggregate order', async () => {
    const rows: OutboxRow[] = [
      buildRow({
        id: 'a1',
        aggregateId: 'agg-a',
        payload: { eventId: 'a1', occurredAt: '2026-04-28T00:00:00.000Z', payload: {} },
      }),
      buildRow({
        id: 'a2',
        aggregateId: 'agg-a',
        payload: { eventId: 'a2', occurredAt: '2026-04-28T00:00:01.000Z', payload: {} },
      }),
      buildRow({
        id: 'b1',
        aggregateId: 'agg-b',
        payload: { eventId: 'b1', occurredAt: '2026-04-28T00:00:00.000Z', payload: {} },
      }),
    ];
    const { prisma, updateCalls } = buildPrisma({ claim: () => rows });
    const bus = buildBus();
    bus.publish.mockImplementation(async (event: { eventId: string }) => {
      // a2 fails; a1 and b1 succeed. A failed row does not block the rest of the batch — every
      // claimed row is attempted (claimBatch already consumed each row's attempt).
      if (event.eventId === 'a2') throw new Error('listener failed for a2');
    });
    const relay = new OutboxRelayService(prisma, bus);

    const dispatchedCount = await relay.tick();

    expect(dispatchedCount).toBe(2);
    expect(bus.publish).toHaveBeenCalledTimes(3);

    const publishedIds = bus.publish.mock.calls.map(
      (call) => (call[0] as { eventId: string }).eventId,
    );
    expect(publishedIds).toContain('b1');
    expect(publishedIds.indexOf('a1')).toBeLessThan(publishedIds.indexOf('a2'));

    // All three rows got a per-row outcome recorded (2 processedAt, 1 lastError-only).
    // markProcessed's UPDATE also clears lastError, so distinguish recordError by the
    // absence of processedAt rather than by presence of the lastError property alone.
    expect(updateCalls).toHaveLength(3);
    const processedCalls = updateCalls.filter((c) => 'processedAt' in c.data);
    const errorOnlyCalls = updateCalls.filter(
      (c) => 'lastError' in c.data && !('processedAt' in c.data),
    );
    expect(processedCalls).toHaveLength(2);
    expect(errorOnlyCalls).toHaveLength(1);
    expect(errorOnlyCalls[0].where.id).toBe('a2');
  });

  it('does not hold the claim transaction across the publish call', async () => {
    // Build prisma where the tx callback resolves before publish is awaited.
    // We assert ordering by recording the sequence in which the two side
    // effects ran — tx must have committed BEFORE bus.publish.
    const order: string[] = [];
    const row = buildRow();

    const transaction = vi.fn(async <T>(fn: (tx: unknown) => Promise<T>) => {
      const result = await fn(claimTransaction(() => [row]));
      order.push('tx-commit');
      return result;
    });

    const prisma = {
      transaction,
      writeTarget: () => new FakeOutboxDatabase(),
    } as unknown as PrismaService;

    const bus = buildBus();
    bus.publish.mockImplementationOnce(async () => {
      order.push('publish');
    });
    const relay = new OutboxRelayService(prisma, bus);

    await relay.tick();

    expect(order).toEqual(['tx-commit', 'publish']);
  });

  it('logs a warning when stuck rows exist (attempts >= maxAttempts, processedAt IS NULL)', async () => {
    const { prisma, countMock } = buildPrisma({ claim: () => [] });
    countMock.mockResolvedValueOnce({ total: 2 });
    const bus = buildBus();
    const relay = new OutboxRelayService(prisma, bus);

    const warnSpy = vi.spyOn(
      (relay as unknown as { logger: { warn: (m: string) => void } }).logger,
      'warn',
    );

    await relay.tick();

    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('2 permanently-stuck'));
  });

  it('checks for stuck rows at most once per minute', async () => {
    vi.useFakeTimers();
    try {
      const { prisma, countMock } = buildPrisma({ claim: () => [] });
      const relay = new OutboxRelayService(prisma, buildBus());

      await relay.tick();
      await relay.tick();
      expect(countMock).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(60_000);
      await relay.tick();
      expect(countMock).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('skips overlapping ticks while a previous cycle is still running', async () => {
    let claimCalls = 0;
    let publishEntered!: () => void;
    let releasePublish!: () => void;
    const publishEnteredPromise = new Promise<void>((resolve) => (publishEntered = resolve));
    const publishCompleted = new Promise<void>((resolve) => (releasePublish = resolve));

    const { prisma } = buildPrisma({
      claim: () => {
        claimCalls++;
        return claimCalls === 1 ? [buildRow()] : [];
      },
    });
    const bus = buildBus();
    bus.publish.mockImplementationOnce(() => {
      publishEntered();
      return publishCompleted;
    });
    const relay = new OutboxRelayService(prisma, bus);

    const first = relay.tick();
    await publishEnteredPromise;

    expect(await relay.tick()).toBe(0);
    expect(claimCalls).toBe(1);

    releasePublish();
    expect(await first).toBe(1);
  });

  it('starts polling only at application bootstrap, once @OnEvent subscribers are registered', async () => {
    vi.useFakeTimers();
    try {
      const { prisma } = buildPrisma({ claim: () => [] });
      const relay = new OutboxRelayService(prisma, buildBus());

      await vi.advanceTimersByTimeAsync(120_000);
      expect(prisma.transaction).not.toHaveBeenCalled();

      relay.onApplicationBootstrap();
      await vi.advanceTimersByTimeAsync(60_000);
      await relay.onModuleDestroy();

      expect(prisma.transaction).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  describe('draining a backlog within one tick', () => {
    const BATCH_SIZE = 10;

    afterEach(() => {
      delete process.env['OUTBOX_MAX_BATCHES_PER_TICK'];
    });

    function buildRows(count: number, prefix: string): OutboxRow[] {
      return Array.from({ length: count }, (_, index) =>
        buildRow({ id: `${prefix}-${index}`, aggregateId: `${prefix}-agg-${index}` }),
      );
    }

    function claimSequence(...batches: OutboxRow[][]): (limit: number) => OutboxRow[] {
      let call = 0;
      return () => batches[call++] ?? [];
    }

    it('stops after one claim when the batch is not full', async () => {
      const { prisma } = buildPrisma({
        claim: claimSequence(buildRows(3, 'first'), buildRows(BATCH_SIZE, 'second')),
      });
      const relay = new OutboxRelayService(prisma, buildBus());

      expect(await relay.tick()).toBe(3);
      expect(prisma.transaction).toHaveBeenCalledTimes(1);
    });

    it('stops claiming at OUTBOX_MAX_BATCHES_PER_TICK even when every batch is full', async () => {
      process.env['OUTBOX_MAX_BATCHES_PER_TICK'] = '3';
      const { prisma } = buildPrisma({ claim: () => buildRows(BATCH_SIZE, 'full') });
      const relay = new OutboxRelayService(prisma, buildBus());

      expect(await relay.tick()).toBe(3 * BATCH_SIZE);
      expect(prisma.transaction).toHaveBeenCalledTimes(3);
    });

    it('sums only successfully dispatched rows across batches', async () => {
      const { prisma } = buildPrisma({
        claim: claimSequence(buildRows(BATCH_SIZE, 'first'), buildRows(4, 'second')),
      });
      const bus = buildBus();
      bus.publish.mockRejectedValueOnce(new Error('listener failed'));
      const relay = new OutboxRelayService(prisma, bus);

      expect(await relay.tick()).toBe(BATCH_SIZE + 4 - 1);
    });

    it('stops draining when leadership is lost between batches', async () => {
      const isLeader = vi.fn().mockReturnValueOnce(true).mockReturnValue(false);
      const { prisma } = buildPrisma({ claim: () => buildRows(BATCH_SIZE, 'full') });
      const relay = new OutboxRelayService(prisma, buildBus(), { isLeader });

      expect(await relay.tick()).toBe(BATCH_SIZE);
      expect(prisma.transaction).toHaveBeenCalledTimes(1);
    });

    it('stops draining when the relay is stopped between batches', async () => {
      const { prisma } = buildPrisma({
        claim: () => {
          void relay.onModuleDestroy();
          return buildRows(BATCH_SIZE, 'full');
        },
      });
      const relay = new OutboxRelayService(prisma, buildBus());

      expect(await relay.tick()).toBe(BATCH_SIZE);
      expect(prisma.transaction).toHaveBeenCalledTimes(1);
    });

    it('checks for stuck rows once per tick however many batches it drains', async () => {
      const { prisma, countMock } = buildPrisma({
        claim: claimSequence(buildRows(BATCH_SIZE, 'first'), buildRows(BATCH_SIZE, 'second')),
      });
      const relay = new OutboxRelayService(prisma, buildBus());

      expect(await relay.tick()).toBe(2 * BATCH_SIZE);
      expect(prisma.transaction).toHaveBeenCalledTimes(3);
      expect(countMock).toHaveBeenCalledTimes(1);
    });
  });

  it('contains scheduled tick failures so a database outage cannot crash the process', async () => {
    vi.useFakeTimers();
    try {
      const { prisma } = buildPrisma({ claim: () => [] });
      (prisma.transaction as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
        new Error('database unavailable'),
      );
      const relay = new OutboxRelayService(prisma, buildBus());
      const errorSpy = vi.spyOn(
        (relay as unknown as { logger: { error: (message: string) => void } }).logger,
        'error',
      );

      relay.onApplicationBootstrap();
      await vi.advanceTimersByTimeAsync(60_000);
      await relay.onModuleDestroy();

      expect(errorSpy).toHaveBeenCalledWith({ err: expect.any(Error) }, 'Outbox relay tick failed');
    } finally {
      vi.useRealTimers();
    }
  });
});
