import { trace } from '@opentelemetry/api';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startTracing } from './start-tracing';

describe('startTracing', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
    trace.disable();
  });

  it('returns null when OTEL_ENABLED is unset or anything other than "true"', () => {
    delete process.env['OTEL_ENABLED'];
    expect(startTracing()).toBeNull();

    process.env['OTEL_ENABLED'] = 'false';
    expect(startTracing()).toBeNull();

    process.env['OTEL_ENABLED'] = '1';
    expect(startTracing()).toBeNull();
  });

  it('boots the SDK when OTEL_ENABLED=true and leaves the signals to Nest', () => {
    process.env['OTEL_ENABLED'] = 'true';
    process.env['OTEL_EXPORTER_OTLP_ENDPOINT'] = 'http://collector.local:4318';
    process.env['OTEL_TRACES_SAMPLER_RATIO'] = '0.25';

    const onceSpy = vi.spyOn(process, 'once');
    const sdk = startTracing({ serviceName: 'unit-test' });

    expect(sdk).not.toBeNull();
    const events = onceSpy.mock.calls.map(([event]) => event);
    expect(events).not.toContain('SIGTERM');
    expect(events).not.toContain('SIGINT');
  });

  it('names the service from the option when OTEL_SERVICE_NAME is blank', () => {
    process.env['OTEL_ENABLED'] = 'true';
    process.env['OTEL_TRACES_SAMPLER_RATIO'] = '1';
    process.env['OTEL_SERVICE_NAME'] = ' ';

    startTracing({ serviceName: 'unit-test' });

    expect(trace.getTracer('unit-test').startSpan('probe')).toHaveProperty(
      'resource.attributes',
      expect.objectContaining({ 'service.name': 'unit-test' }),
    );
  });
});
