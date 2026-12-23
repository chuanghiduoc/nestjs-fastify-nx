import { ConfigService } from '@nestjs/config';
import { APP_FILTER } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { TerminusModule } from '@nestjs/terminus';
import { Test } from '@nestjs/testing';
import * as Sentry from '@sentry/nestjs';
import { ClsService } from 'nestjs-cls';
import { I18nService } from 'nestjs-i18n';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { startSentry } from '@nestjs-fastify-nx/infra/observability';
import { startRecordingServer, type RecordingServer } from '@nestjs-fastify-nx/testing';
import { GlobalExceptionFilter } from '../filters/global-exception.filter';
import { CoreHealthProbes, DeepHealthProbes } from './health-probes';
import { HealthController } from './health.controller';

const PROBES = 20;
const databaseDown = async () => ({ database: { status: 'down' as const, error: 'probe_failed' } });

describe('readiness probe while the database is down', () => {
  let sentry: RecordingServer;
  let app: NestFastifyApplication;

  beforeAll(async () => {
    sentry = await startRecordingServer();
    vi.stubEnv('SENTRY_DSN', `http://public@${sentry.host}/1`);
    vi.stubEnv('SENTRY_TRACES_SAMPLE_RATE', '0');
    startSentry({ serviceName: 'api' });
    const moduleRef = await Test.createTestingModule({
      imports: [TerminusModule],
      controllers: [HealthController],
      providers: [
        { provide: CoreHealthProbes, useValue: { all: () => [databaseDown] } },
        { provide: DeepHealthProbes, useValue: { all: () => [] } },
        { provide: ConfigService, useValue: { get: () => '' } },
        { provide: I18nService, useValue: { translate: (key: string) => key } },
        { provide: ClsService, useValue: { get: () => undefined } },
        { provide: APP_FILTER, useClass: GlobalExceptionFilter },
      ],
    }).compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  afterAll(async () => {
    await app.close();
    await Sentry.close(2_000);
    vi.unstubAllEnvs();
    await sentry.close();
  });

  async function probe(urls: string[]): Promise<{ statuses: Set<number>; events: number }> {
    const before = countEvents();
    const statuses = new Set<number>();
    for (const url of urls) {
      const response = await app.inject({ method: 'GET', url });
      statuses.add(response.statusCode);
    }
    await Sentry.flush(5_000);
    return { statuses, events: countEvents() - before };
  }

  const countEvents = () => sentry.bodies.filter((body) => body.includes('{"type":"event"')).length;

  it('sends no error event for one probe route', async () => {
    const { statuses, events } = await probe(Array(PROBES).fill('/health/ready'));
    expect(statuses).toEqual(new Set([503]));
    expect(events).toBe(0);
  });

  it('sends no error event when a load balancer and Kubernetes use two routes', async () => {
    const urls = Array.from({ length: PROBES }, (_, i) => (i % 2 ? '/health' : '/health/ready'));
    const { statuses, events } = await probe(urls);
    expect(statuses).toEqual(new Set([503]));
    expect(events).toBe(0);
  });
});
