import { Controller, Get } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { ClsModule } from 'nestjs-cls';
import { I18nService } from 'nestjs-i18n';
import { Logger, LoggerModule } from 'nestjs-pino';
import type { Options } from 'pino-http';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildPinoLoggerConfig } from '@nestjs-fastify-nx/infra/observability';
import { GlobalExceptionFilter } from '../filters/global-exception.filter';

const RAW_MESSAGE = 'connect postgresql://admin:MSGSECRET@db/app';

@Controller()
class BrokenController {
  @Get('boom')
  readBrokenRow(): never {
    throw new TypeError(RAW_MESSAGE);
  }
}

interface LogRecord {
  msg: string;
  err?: { type?: string } & Record<string, unknown>;
}

describe('log record of an unhandled error in production', () => {
  const lines: string[] = [];
  let app: NestFastifyApplication;

  beforeAll(async () => {
    vi.stubEnv('NODE_ENV', 'production');
    const config = buildPinoLoggerConfig();
    const sink = { write: (line: string) => void lines.push(line) };
    const moduleRef = await Test.createTestingModule({
      imports: [
        ClsModule.forRoot({ global: true, middleware: { mount: true } }),
        LoggerModule.forRoot({ ...config, pinoHttp: [config.pinoHttp as Options, sink] }),
      ],
      controllers: [BrokenController],
      providers: [
        { provide: I18nService, useValue: { translate: (key: string) => key } },
        { provide: APP_FILTER, useClass: GlobalExceptionFilter },
      ],
    }).compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    app.useLogger(app.get(Logger));
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  beforeEach(() => {
    lines.length = 0;
  });

  afterAll(async () => {
    await app.close();
    vi.unstubAllEnvs();
  });

  const records = () => lines.map((line) => JSON.parse(line) as LogRecord);

  it('names the class and the place of an unhandled error, and not its message', async () => {
    await app.inject({ method: 'GET', url: '/boom' });
    const record = records().find(({ msg }) => msg === 'Unhandled exception');

    expect(record?.err?.type).toBe('TypeError');
    expect(JSON.stringify(record?.err)).toContain('readBrokenRow');
    expect(lines.join('')).not.toContain('MSGSECRET');
  });
});
