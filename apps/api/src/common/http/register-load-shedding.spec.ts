import Fastify from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { registerLoadShedding } from './register-load-shedding';

const SAMPLE_INTERVAL_MS = 1_000;

function stallEventLoop(ms: number): void {
  const end = Date.now() + ms;
  while (Date.now() < end);
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitForAnOverloadedSample(): Promise<void> {
  await pause(SAMPLE_INTERVAL_MS / 10);
  stallEventLoop(SAMPLE_INTERVAL_MS / 2);
  await pause(SAMPLE_INTERVAL_MS);
}

describe('registerLoadShedding', () => {
  const app = Fastify();
  afterEach(() => app.close());

  it('stops a refused request before its hooks and its handler', async () => {
    const reached: string[] = [];
    app.addHook('onSend', async (_req, _reply, payload) => payload);
    await registerLoadShedding(app, 1);
    app.addHook('preHandler', async () => {
      reached.push('preHandler');
    });
    app.get('/resource', async () => {
      reached.push('handler');
      return {};
    });
    await app.ready();

    await waitForAnOverloadedSample();
    const reply = await app.inject('/resource');
    await new Promise((resolve) => setImmediate(resolve));

    expect(reply.statusCode).toBe(503);
    expect(reply.headers['retry-after']).toBe('10');
    expect(reached).toEqual([]);
  });
});
