import { createRequire } from 'node:module';
import type * as HttpModule from 'node:http';
import type { AddressInfo } from 'node:net';
import * as Sentry from '@sentry/nestjs';
import { startRecordingServer, type RecordingServer } from '@nestjs-fastify-nx/testing';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { startSentry } from './start-sentry';

const requireAsBundleDoes = createRequire(import.meta.url);
const REQUESTS = 200;
const CONFIGURED_RATE = 0.01;
const HIGHEST_PLAUSIBLE_SAMPLE = 15;
const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';
const FORCED_TRACE = { 'sentry-trace': `${TRACE}-00f067aa0ba902b7-1` };
const FORCED_RANDOM = {
  'sentry-trace': `${TRACE}-00f067aa0ba902b7-1`,
  baggage: `sentry-trace_id=${TRACE},sentry-sample_rand=0.000001,sentry-sample_rate=0.01,sentry-sampled=true`,
};

describe('sampling decision of an anonymous caller', () => {
  let sentry: RecordingServer;
  let api: HttpModule.Server;
  let url: string;

  beforeAll(async () => {
    sentry = await startRecordingServer();
    vi.stubEnv('SENTRY_DSN', `http://public@${sentry.host}/1`);
    vi.stubEnv('SENTRY_TRACES_SAMPLE_RATE', String(CONFIGURED_RATE));
    vi.stubEnv('NODE_ENV', 'production');
    startSentry({ serviceName: 'api' });
    const { createServer } = requireAsBundleDoes('node:http') as typeof HttpModule;
    api = createServer((_request, response) => void response.end('ok'));
    await new Promise<void>((resolve) => api.listen(0, '127.0.0.1', resolve));
    url = `http://127.0.0.1:${(api.address() as AddressInfo).port}/api/v1/health/live`;
  });

  afterAll(async () => {
    api.close();
    await Sentry.close(2_000);
    vi.unstubAllEnvs();
    await sentry.close();
  });

  const countServerSpans = () =>
    sentry.bodies.join('\n').split('"auto.http.http_server"').length - 1;

  async function sampledRequests(headers: Record<string, string>): Promise<number> {
    const before = countServerSpans();
    for (let index = 0; index < REQUESTS; index += 1) {
      await Sentry.suppressTracing(() => fetch(url, { headers }));
    }
    await Sentry.flush(5_000);
    return countServerSpans() - before;
  }

  it.each<[string, Record<string, string>]>([
    ['no trace header', {}],
    ['a sentry-trace header with the sampled flag', FORCED_TRACE],
    ['a sentry-trace header and a chosen sample_rand', FORCED_RANDOM],
  ])('stays with the server for %s', async (_label, headers) => {
    await expect(sampledRequests(headers)).resolves.toBeLessThanOrEqual(HIGHEST_PLAUSIBLE_SAMPLE);
  });
});
