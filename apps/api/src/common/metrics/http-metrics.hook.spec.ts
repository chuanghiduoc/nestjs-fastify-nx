/// <reference types="vitest/globals" />
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { HttpAdapterHost } from '@nestjs/core';
import Fastify, { type FastifyInstance } from 'fastify';
import { HttpMetricsHook } from './http-metrics.hook';
import { MetricsService } from './metrics.service';

describe('HttpMetricsHook', () => {
  let app: FastifyInstance;
  let metrics: MetricsService;

  beforeEach(() => {
    app = Fastify();
    metrics = new MetricsService();
    metrics.onModuleInit();
    const adapterHost = {
      httpAdapter: { getInstance: () => app },
    } as unknown as HttpAdapterHost;
    new HttpMetricsHook(adapterHost, metrics).onApplicationBootstrap();
  });

  afterEach(async () => {
    metrics.onModuleDestroy();
    await app.close();
  });

  it('records the route template and final rewritten status', async () => {
    app.get('/items/:id', async (_request, reply) => reply.status(503).send({ ok: false }));
    await app.inject('/items/123');

    const output = await metrics.render();
    expect(output).toContain(
      'http_requests_total{method="GET",route="/items/:id",status_code="503",app="api"} 1',
    );
    expect(output).toContain('http_request_duration_seconds_count');
  });

  it('still records a hijacked Fastify response', async () => {
    app.get('/delegated', async (_request, reply) => {
      reply.hijack();
      reply.raw.statusCode = 204;
      reply.raw.end();
    });
    await app.inject('/delegated');

    expect(await metrics.render()).toContain(
      'http_requests_total{method="GET",route="/delegated",status_code="204",app="api"} 1',
    );
  });

  it('records a request that an earlier onRequest hook rejected', async () => {
    const early = Fastify();
    early.addHook('onRequest', async (_request, reply) => reply.status(403).send({ ok: false }));
    const adapterHost = {
      httpAdapter: { getInstance: () => early },
    } as unknown as HttpAdapterHost;
    new HttpMetricsHook(adapterHost, metrics).onApplicationBootstrap();
    early.post('/writes', async () => ({ ok: true }));
    try {
      await early.inject({ method: 'POST', url: '/writes' });
    } finally {
      await early.close();
    }

    const output = await metrics.render();
    expect(output).toContain(
      'http_requests_total{method="POST",route="/writes",status_code="403",app="api"} 1',
    );
    expect(output).toContain(
      'http_request_duration_seconds_count{app="api",method="POST",route="/writes",status_code="403"} 1',
    );
  });
});
