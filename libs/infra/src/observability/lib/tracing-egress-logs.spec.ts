import { createRequire } from 'node:module';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Writable } from 'node:stream';
import { trace } from '@opentelemetry/api';
import type pinoFactory from 'pino';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildPinoLoggerConfig } from './pino-logger-config';
import { startTracing } from './start-tracing';

const requireAsBundleDoes = createRequire(import.meta.url);

describe('signals that the API pushes to the collector with OTEL_ENABLED=true', () => {
  const requests: { path: string; body: string }[] = [];
  const logLines: string[] = [];
  let collector: Server;

  beforeAll(async () => {
    collector = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        requests.push({ path: request.url ?? '', body: Buffer.concat(chunks).toString() });
        response.end('{}');
      });
    });
    await new Promise<void>((resolve) => collector.listen(0, '127.0.0.1', resolve));
    vi.stubEnv('OTEL_ENABLED', 'true');
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv(
      'OTEL_EXPORTER_OTLP_ENDPOINT',
      `http://127.0.0.1:${(collector.address() as AddressInfo).port}`,
    );
    const sdk = startTracing({ serviceName: 'nestjs-fastify-api' });
    const pino = requireAsBundleDoes('pino') as typeof pinoFactory;
    const { mixin, base, formatters, serializers, redact } = buildPinoLoggerConfig()
      .pinoHttp as Parameters<typeof pino>[0] & object;
    const destination = new Writable({
      write(chunk: Buffer, _encoding, done) {
        logLines.push(chunk.toString());
        done();
      },
    });
    const logger = pino({ mixin, base, formatters, serializers, redact } as never, destination);
    trace.getTracer('fixture').startActiveSpan('request', (span) => {
      logger.info({ userId: 'user-1', password: 'PASSWORDNEEDLE' }, 'ORDINARY LOG LINE');
      span.end();
    });
    await sdk?.shutdown();
  });

  afterAll(() => {
    vi.unstubAllEnvs();
    collector.close();
  });

  it('are traces only, as the documentation says', () => {
    const paths = [...new Set(requests.map(({ path }) => path))].sort();

    expect(logLines[0]).toMatch(/"trace_id":"[0-9a-f]{32}"/);
    expect(paths).toEqual(['/v1/traces']);
  });
});
