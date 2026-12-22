import { randomUUID } from 'node:crypto';
import { startRecordingServer } from '@nestjs-fastify-nx/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { startTracing } from './start-tracing';

describe('data that the trace collector receives', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('has no query value of an outgoing fetch', async () => {
    const [collector, provider] = await Promise.all([
      startRecordingServer(),
      startRecordingServer(),
    ]);
    vi.stubEnv('OTEL_ENABLED', 'true');
    vi.stubEnv('OTEL_EXPORTER_OTLP_ENDPOINT', `http://${collector.host}`);
    vi.stubEnv('OTEL_TRACES_SAMPLER_RATIO', '1');
    const clientSecret = randomUUID();

    const sdk = startTracing({ serviceName: 'fixture' });
    await fetch(`http://${provider.host}/oauth/token?client_secret=${clientSecret}`);
    await sdk?.shutdown();
    await Promise.all([collector.close(), provider.close()]);

    const traces = collector.bodies.join('\n');
    expect(traces).toContain('/oauth/token');
    expect(traces).not.toContain(clientSecret);
  });
});
