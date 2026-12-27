/// <reference types="vitest/globals" />
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { HealthIndicatorService } from '@nestjs/terminus';
import { rawSqlStub } from '@nestjs-fastify-nx/testing';
import type { PrismaService } from '@nestjs-fastify-nx/infra/database';
import { PrismaHealthIndicator } from './prisma-health.indicator';

function buildPrisma(query: ReturnType<typeof vi.fn>): PrismaService {
  return { writeTarget: () => ({ raw: rawSqlStub(), query }) } as unknown as PrismaService;
}

describe('PrismaHealthIndicator', () => {
  let query: ReturnType<typeof vi.fn>;
  let indicator: PrismaHealthIndicator;

  beforeEach(() => {
    query = vi.fn();
    indicator = new PrismaHealthIndicator(new HealthIndicatorService(), buildPrisma(query));
  });

  it('reports down and sanitizes the error when the query rejects', async () => {
    query.mockRejectedValueOnce(new Error('password authentication failed for user "app"'));

    const result = await indicator.isHealthy('database');

    expect(result['database']).toMatchObject({ status: 'down', error: 'probe_failed' });
  });

  it('reports down when the query hangs past the probe timeout', async () => {
    vi.useFakeTimers();
    try {
      query.mockImplementationOnce(() => new Promise(() => undefined));

      const resultPromise = indicator.isHealthy('database');
      await vi.advanceTimersByTimeAsync(2_000);
      const result = await resultPromise;

      expect(result['database']).toMatchObject({ status: 'down', error: 'probe_failed' });
    } finally {
      vi.useRealTimers();
    }
  });
});
