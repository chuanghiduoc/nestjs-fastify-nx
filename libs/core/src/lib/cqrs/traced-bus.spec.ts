import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import { SpanStatusCode, trace } from '@opentelemetry/api';
import {
  TracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from '@opentelemetry/sdk-trace';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import type { ModuleRef } from '@nestjs/core';
import { TracedCommandBus } from './traced-command-bus';
import { TracedQueryBus } from './traced-query-bus';
import { CqrsMetricsRecorderHolder } from './cqrs-metrics-recorder.holder';
import type { CqrsMetricsRecorder } from './cqrs-metrics-recorder.port';

class Ping {}

interface TracedBus {
  execute(message: Ping): Promise<unknown>;
}

const BUSES = [
  {
    kind: 'command',
    create: (): TracedBus => new TracedCommandBus({} as ModuleRef),
    base: CommandBus.prototype,
    recorded: (recorder: CqrsMetricsRecorder) => recorder.recordCommand,
  },
  {
    kind: 'query',
    create: (): TracedBus => new TracedQueryBus({} as ModuleRef),
    base: QueryBus.prototype,
    recorded: (recorder: CqrsMetricsRecorder) => recorder.recordQuery,
  },
] as const;

const exporter = new InMemorySpanExporter();
const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });

beforeAll(() => {
  trace.setGlobalTracerProvider(provider);
});

afterAll(async () => {
  trace.disable();
  await provider.shutdown();
});

describe.each(BUSES)('Traced $kind bus', ({ kind, create, base, recorded }) => {
  let recorder: CqrsMetricsRecorder;

  beforeEach(() => {
    exporter.reset();
    recorder = { recordCommand: vi.fn(), recordQuery: vi.fn() };
    CqrsMetricsRecorderHolder.set(recorder);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    CqrsMetricsRecorderHolder.reset();
  });

  it(`starts a ${kind}.<Name> span and records a success metric`, async () => {
    vi.spyOn(base, 'execute').mockResolvedValue('ok');

    const result = await create().execute(new Ping());

    expect(result).toBe('ok');
    const spans = exporter.getFinishedSpans();
    expect(spans).toHaveLength(1);
    expect(spans[0].name).toBe(`${kind}.Ping`);
    expect(spans[0].status.code).toBe(SpanStatusCode.OK);
    expect(recorded(recorder)).toHaveBeenCalledWith('Ping', 'success', expect.any(Number));
  });

  it('records the exception, sets an error span status, and re-throws on failure', async () => {
    vi.spyOn(base, 'execute').mockRejectedValue(new Error('boom'));

    await expect(create().execute(new Ping())).rejects.toThrow('boom');

    const spans = exporter.getFinishedSpans();
    expect(spans).toHaveLength(1);
    expect(spans[0].status.code).toBe(SpanStatusCode.ERROR);
    expect(spans[0].events.some((event) => event.name === 'exception')).toBe(true);
    expect(recorded(recorder)).toHaveBeenCalledWith('Ping', 'error', expect.any(Number));
  });

  it('keeps the result and the original error when the metrics recorder throws', async () => {
    vi.mocked(recorded(recorder)).mockImplementation(() => {
      throw new Error('recorder down');
    });

    vi.spyOn(base, 'execute').mockResolvedValueOnce('ok');
    await expect(create().execute(new Ping())).resolves.toBe('ok');

    vi.spyOn(base, 'execute').mockRejectedValueOnce(new Error('boom'));
    await expect(create().execute(new Ping())).rejects.toThrow('boom');
  });

  it('does not throw when no metrics recorder is registered', async () => {
    CqrsMetricsRecorderHolder.reset();
    vi.spyOn(base, 'execute').mockResolvedValue('ok');

    await expect(create().execute(new Ping())).resolves.toBe('ok');
  });
});
