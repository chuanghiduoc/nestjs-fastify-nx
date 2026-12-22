import { beforeEach, describe, expect, it, vi } from 'vitest';
import { OutboxLagCollector } from './outbox-lag.collector';
import type { MetricsService } from './metrics.service';
import type { MetricsLeaderService } from './metrics-leader.service';
import type { PrismaService } from '@nestjs-fastify-nx/infra/database';
import type { ConfigService } from '@nestjs/config';
import type { EnvConfig } from '../../config/env.validation';

const MAX_ATTEMPTS = 7;

function makeConfig(): ConfigService<EnvConfig, true> {
  return {
    get: (key: string) => (key === 'OUTBOX_MAX_ATTEMPTS' ? MAX_ATTEMPTS : undefined),
  } as unknown as ConfigService<EnvConfig, true>;
}

type LeaderStub = MetricsLeaderService & { lostHandlers: Array<() => void> };

function makeLeader(isLeader: boolean): LeaderStub {
  const lostHandlers: Array<() => void> = [];
  return {
    isLeader: () => isLeader,
    onLeadershipLost: (handler: () => void) => lostHandlers.push(handler),
    lostHandlers,
  } as unknown as LeaderStub;
}

function makeMockPrisma(lagSeconds: number | null, parkedEvents = 0): PrismaService {
  const $queryRaw = vi
    .fn()
    .mockResolvedValue([{ lag_seconds: lagSeconds, parked_events: parkedEvents }]);
  return { writeTarget: () => ({ $queryRaw }) } as unknown as PrismaService;
}

function issuedStatement(prisma: PrismaService): { sql: string; values: unknown[] } {
  const [strings, ...values] = vi.mocked(prisma.writeTarget().$queryRaw).mock.calls[0] as [
    TemplateStringsArray,
    ...unknown[],
  ];
  return { sql: strings.join('?'), values };
}

function makeMockMetrics(): MetricsService {
  return {
    outboxLagSeconds: { set: vi.fn(), reset: vi.fn() },
    outboxParkedEvents: { set: vi.fn(), reset: vi.fn() },
  } as unknown as MetricsService;
}

describe('OutboxLagCollector', () => {
  let prisma: PrismaService;
  let metrics: MetricsService;
  let collector: OutboxLagCollector;

  beforeEach(() => {
    prisma = makeMockPrisma(42.5);
    metrics = makeMockMetrics();
    collector = new OutboxLagCollector(prisma, metrics, makeLeader(true), makeConfig());
  });

  it('records nothing when this replica is not the collector leader', async () => {
    collector = new OutboxLagCollector(prisma, metrics, makeLeader(false), makeConfig());

    await collector.collect();

    expect(prisma.writeTarget().$queryRaw).not.toHaveBeenCalled();
    expect(metrics.outboxLagSeconds.set).not.toHaveBeenCalled();
  });

  it('discards a result that arrives after this replica lost the lease', async () => {
    const leader = makeLeader(true);
    const isLeader = vi.fn().mockReturnValueOnce(true).mockReturnValue(false);
    leader.isLeader = isLeader;
    collector = new OutboxLagCollector(prisma, metrics, leader, makeConfig());

    await collector.collect();

    expect(prisma.writeTarget().$queryRaw).toHaveBeenCalledOnce();
    expect(metrics.outboxLagSeconds.set).not.toHaveBeenCalled();
    expect(metrics.outboxParkedEvents.set).not.toHaveBeenCalled();
  });

  it('sets the gauge to the lag_seconds returned by the query', async () => {
    await collector.collect();

    expect(metrics.outboxLagSeconds.set).toHaveBeenCalledWith(42.5);
  });

  it('sets the parked gauge to the parked_events returned by the query', async () => {
    prisma = makeMockPrisma(42.5, 3);
    collector = new OutboxLagCollector(prisma, metrics, makeLeader(true), makeConfig());

    await collector.collect();

    expect(metrics.outboxParkedEvents.set).toHaveBeenCalledWith(3);
  });

  it('splits live rows from parked rows at the configured retry budget', async () => {
    await collector.collect();

    const { sql, values } = issuedStatement(prisma);
    expect(sql).toContain('FILTER (WHERE attempts < ?)');
    expect(sql).toContain('FILTER (WHERE attempts >= ?)');
    expect(values).toEqual([MAX_ATTEMPTS, MAX_ATTEMPTS]);
  });

  it('sets the gauge to 0 when lag_seconds is null (no unprocessed events)', async () => {
    prisma = makeMockPrisma(null);
    collector = new OutboxLagCollector(prisma, metrics, makeLeader(true), makeConfig());

    await collector.collect();

    expect(metrics.outboxLagSeconds.set).toHaveBeenCalledWith(0);
  });

  it('does not update the gauge when the query rejects — gauge stays stale', async () => {
    vi.mocked(prisma.writeTarget().$queryRaw).mockRejectedValueOnce(new Error('timeout'));

    await expect(collector.collect()).resolves.toBeUndefined();

    expect(metrics.outboxLagSeconds.set).not.toHaveBeenCalled();
    expect(metrics.outboxParkedEvents.set).not.toHaveBeenCalled();
  });

  it('issues the correct SQL targeting unprocessed outbox rows', async () => {
    await collector.collect();

    const { sql } = issuedStatement(prisma);
    expect(sql).toContain('"outbox_events"');
    expect(sql).toContain('"processedAt" IS NULL');
    expect(sql).toContain('MIN("createdAt")');
  });

  // A gauge is last-write-wins per replica: an ex-leader that merely stops writing keeps exporting
  // its final value, so Prometheus would scrape a frozen series from it alongside the live one.
  it('clears both gauges when this replica loses the collector lease', () => {
    const leader = makeLeader(true);
    collector = new OutboxLagCollector(prisma, metrics, leader, makeConfig());

    collector.onModuleInit();
    expect(metrics.outboxLagSeconds.reset).not.toHaveBeenCalled();
    expect(metrics.outboxParkedEvents.reset).not.toHaveBeenCalled();

    for (const handler of leader.lostHandlers) handler();

    expect(metrics.outboxLagSeconds.reset).toHaveBeenCalledOnce();
    expect(metrics.outboxParkedEvents.reset).toHaveBeenCalledOnce();
  });
});
