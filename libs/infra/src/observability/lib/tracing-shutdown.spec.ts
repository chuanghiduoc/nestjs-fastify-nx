import { createServer, get, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { Controller, Get, Module, type OnModuleDestroy } from '@nestjs/common';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { trace } from '@opentelemetry/api';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { startTracing } from './start-tracing';
import { TracingShutdown } from './tracing-shutdown';

const REQUEST_SPAN = 'request in flight at the signal';
const JOB_SPAN = 'job in flight at the signal';

async function recordSpan(name: string, durationMs: number): Promise<void> {
  const span = trace.getTracer('fixture').startSpan(name);
  await sleep(durationMs);
  span.end();
}

@Controller()
class SlowController {
  @Get('slow')
  async slow(): Promise<string> {
    await recordSpan(REQUEST_SPAN, 400);
    return 'done';
  }
}

class RunningJob implements OnModuleDestroy {
  onModuleDestroy(): Promise<void> {
    return recordSpan(JOB_SPAN, 200);
  }
}

@Module({ controllers: [SlowController], providers: [RunningJob, TracingShutdown] })
class DrainingModule {}

describe('the spans of a request and a job that end while the process drains', () => {
  const bodies: string[] = [];
  let collector: Server;
  let app: NestFastifyApplication;
  let onSigterm: ((signal: 'SIGTERM') => void) | undefined;

  beforeAll(async () => {
    collector = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        bodies.push(Buffer.concat(chunks).toString());
        response.end('{}');
      });
    });
    await new Promise<void>((resolve) => collector.listen(0, '127.0.0.1', resolve));
    const { port } = collector.address() as AddressInfo;
    vi.stubEnv('OTEL_ENABLED', 'true');
    vi.stubEnv('OTEL_LOGS_EXPORTER', 'none');
    vi.stubEnv('OTEL_EXPORTER_OTLP_ENDPOINT', `http://127.0.0.1:${port}`);
    const before = new Set(process.listeners('SIGTERM'));
    startTracing({ serviceName: 'fixture' });
    onSigterm = process.listeners('SIGTERM').find((listener) => !before.has(listener));
    const moduleRef = await Test.createTestingModule({ imports: [DrainingModule] }).compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    await app.listen(0, '127.0.0.1');
  });

  afterAll(() => {
    vi.unstubAllEnvs();
    collector.close();
  });

  it('reach the collector', async () => {
    const { port } = app.getHttpServer().address() as AddressInfo;
    get({ host: '127.0.0.1', port, path: '/slow', agent: false }, (response) => response.resume());
    await sleep(100);
    onSigterm?.('SIGTERM');
    await app.close();

    const received = bodies.join('\n');
    expect(received).toContain(REQUEST_SPAN);
    expect(received).toContain(JOB_SPAN);
  });
});
