import { BaseWsExceptionFilter } from '@nestjs/websockets';
import { Logger as NestLogger, type ArgumentsHost } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { Logger, LoggerModule } from 'nestjs-pino';
import type { Options } from 'pino-http';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildPinoLoggerConfig } from '@nestjs-fastify-nx/infra/observability';

const RAW_MESSAGE = 'connect postgresql://admin:MSGSECRET@db/app';

describe('an error that is logged without a text of its own', () => {
  const lines: string[] = [];
  let moduleRef: TestingModule;

  beforeAll(async () => {
    vi.stubEnv('NODE_ENV', 'production');
    const config = buildPinoLoggerConfig();
    const sink = { write: (line: string) => void lines.push(line) };
    moduleRef = await Test.createTestingModule({
      imports: [LoggerModule.forRoot({ ...config, pinoHttp: [config.pinoHttp as Options, sink] })],
    }).compile();
    NestLogger.overrideLogger(moduleRef.get(Logger));
  });

  beforeEach(() => {
    lines.length = 0;
  });

  afterAll(async () => {
    await moduleRef.close();
    vi.unstubAllEnvs();
  });

  it('does not reach the log as text when a caller passes only { err }', () => {
    new NestLogger('Probe').error({ err: new TypeError(RAW_MESSAGE) });

    expect(lines).toHaveLength(1);
    expect(lines.join('')).not.toContain('MSGSECRET');
  });

  it('does not reach the log as text when Nest logs an unknown WebSocket error', () => {
    const client = { emit: () => undefined };
    const host = {
      switchToWs: () => ({
        getClient: () => client,
        getData: () => undefined,
        getPattern: () => 'ping',
      }),
    } as unknown as ArgumentsHost;
    new BaseWsExceptionFilter().catch(new TypeError(RAW_MESSAGE) as never, host);

    expect(lines).toHaveLength(1);
    expect(lines.join('')).not.toContain('MSGSECRET');
  });
});
