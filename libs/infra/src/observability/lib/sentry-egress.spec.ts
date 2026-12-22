import { randomUUID } from 'node:crypto';
import * as Sentry from '@sentry/nestjs';
import { startRecordingServer, type RecordingServer } from '@nestjs-fastify-nx/testing';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { startSentry } from './start-sentry';

const FLUSH_TIMEOUT_MS = 5_000;
const linkSignature = randomUUID();
const authorizationCode = randomUUID();
const accountEmail = 'person@example.test';

describe('data that Sentry receives', () => {
  let sentry: RecordingServer;
  let provider: RecordingServer;

  const envelopesOfType = (type: string) =>
    sentry.bodies.filter((body) => body.includes(`{"type":"${type}"`)).join('\n');

  beforeAll(async () => {
    [sentry, provider] = await Promise.all([startRecordingServer(), startRecordingServer()]);
    vi.stubEnv('SENTRY_DSN', `http://public@${sentry.host}/1`);
    vi.stubEnv('SENTRY_TRACES_SAMPLE_RATE', '1');
    vi.stubEnv('NODE_ENV', 'test');
    vi.stubEnv('OTEL_ENABLED', 'false');
    startSentry({ serviceName: 'api' });

    await Sentry.startSpan({ name: 'fixture' }, async () => {
      await fetch(`http://${provider.host}/media/1.png?oh=${linkSignature}`);
      await fetch(`http://${provider.host}/oauth/callback?code=${authorizationCode}`);
      const attributes = {
        'account.email': accountEmail,
        'url.full': `https://cdn.example.test/1.png?sig=${linkSignature}`,
      };
      Sentry.startSpan({ name: 'manual', attributes }, () => undefined);
      Sentry.captureException(new Error('fixture'));
    });
    await Sentry.flush(FLUSH_TIMEOUT_MS);
  });

  afterAll(async () => {
    await Sentry.close(FLUSH_TIMEOUT_MS);
    vi.unstubAllEnvs();
    await Promise.all([sentry?.close(), provider?.close()]);
  });

  it('has no query value of a request in a span', () => {
    const spans = envelopesOfType('span');

    expect(spans).toContain('/media/1.png');
    expect(spans).toContain('/oauth/callback');
    expect(spans).not.toContain(linkSignature);
    expect(spans).not.toContain(authorizationCode);
  });

  it('has no personal data in the attributes of a span', () => {
    const spans = envelopesOfType('span');

    expect(spans).toContain('account.email');
    expect(spans).not.toContain(accountEmail);
  });

  it('has no query value of a request in the breadcrumbs of an error', () => {
    const errors = envelopesOfType('event');

    expect(errors).toContain('/media/1.png');
    expect(errors).not.toContain(linkSignature);
    expect(errors).not.toContain(authorizationCode);
  });
});
