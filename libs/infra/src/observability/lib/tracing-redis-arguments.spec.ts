import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { createServer, type AddressInfo } from 'node:net';
import { trace } from '@opentelemetry/api';
import type * as Ioredis from 'ioredis';
import { startRecordingServer } from '@nestjs-fastify-nx/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { startTracing } from './start-tracing';

const requireAsBundleDoes = createRequire(import.meta.url);

async function startReplyingRedis() {
  const server = createServer((socket) => {
    socket.on('data', (chunk) => {
      const commands = chunk.toString().match(/^\*\d+\r\n/gm) ?? [];
      socket.write('+OK\r\n'.repeat(commands.length));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { port: (server.address() as AddressInfo).port, close: () => server.close() };
}

describe('Redis data that the trace collector receives', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('has the command name and no argument of a script', async () => {
    const [collector, server] = await Promise.all([startRecordingServer(), startReplyingRedis()]);
    vi.stubEnv('OTEL_ENABLED', 'true');
    vi.stubEnv('OTEL_EXPORTER_OTLP_ENDPOINT', `http://${collector.host}`);
    const resetToken = randomUUID();

    const sdk = startTracing({ serviceName: 'fixture' });
    const { Redis } = requireAsBundleDoes('ioredis') as typeof Ioredis;
    const redis = new Redis({ host: '127.0.0.1', port: server.port, enableReadyCheck: false });
    await trace.getTracer('fixture').startActiveSpan('request', async (span) => {
      await redis.eval('return 1', 1, 'bull:email', `https://app.test/reset?token=${resetToken}`);
      span.end();
    });
    redis.disconnect();
    await sdk?.shutdown();
    server.close();
    await collector.close();

    const traces = collector.bodies.join('\n');
    expect(traces).toContain('"db.operation.name","value":{"stringValue":"eval"}');
    expect(traces).not.toContain(resetToken);
  });
});
