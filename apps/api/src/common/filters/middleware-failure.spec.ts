import { Controller, Get, Module, type MiddlewareConsumer, type NestModule } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { I18nService } from 'nestjs-i18n';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DomainException } from '@nestjs-fastify-nx/core';
import type { RequestIdCarrier } from '../logging/request-id';
import { GlobalExceptionFilter } from './global-exception.filter';

const REQUEST_ID = 'request-of-the-middleware';

function failWith(error: Error): (request: RequestIdCarrier) => never {
  return (request) => {
    request.requestId = REQUEST_ID;
    throw error;
  };
}

@Controller()
class ReachableController {
  @Get(['broken', 'refused'])
  answer(): string {
    return 'reached';
  }
}

@Module({
  controllers: [ReachableController],
  providers: [
    { provide: I18nService, useValue: { translate: (key: string) => key } },
    { provide: APP_FILTER, useClass: GlobalExceptionFilter },
  ],
})
class FailingMiddlewareModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer
      .apply(failWith(new TypeError('connect postgresql://admin:secret@db/app')))
      .forRoutes('broken');
    consumer
      .apply(failWith(new DomainException({ kind: 'forbidden', violations: [] })))
      .forRoutes('refused');
  }
}

describe('GlobalExceptionFilter for an error thrown by a middleware', () => {
  let app: NestFastifyApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [FailingMiddlewareModule],
    }).compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter(), {
      logger: false,
    });
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  afterAll(async () => {
    await app.close();
  });

  it.each([
    ['/broken?token=1', 500, 'internal_server_error'],
    ['/refused', 403, 'business_rule_violation'],
  ])('answers %s with a problem of status %i', async (url, status, code) => {
    const response = await app.inject({ method: 'GET', url });

    expect(response.statusCode).toBe(status);
    expect(response.headers['content-type']).toContain('application/problem+json');
    expect(response.json()).toMatchObject({ status, code, requestId: REQUEST_ID });
    expect(response.body).not.toContain('secret');
  });
});
