import './tracing';
import { NestFactory } from '@nestjs/core';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { ConfigService } from '@nestjs/config';
import { Logger } from 'nestjs-pino';
import { reportFatalError, startSentry } from '@nestjs-fastify-nx/infra/observability';
import { AppModule } from './app/app.module';
import { configureHttpApp, createHttpAdapter } from './bootstrap/configure-http-app';
import { setupSwagger } from './common/swagger/swagger.config';
import { registerDevRequestLogger } from './common/logging/dev-request-logger';
import type { EnvConfig } from './config/env.validation';

startSentry({ serviceName: 'nestjs-fastify-api', profiling: true });

async function bootstrap() {
  const app = await NestFactory.create<NestFastifyApplication>(AppModule, createHttpAdapter(), {
    bufferLogs: true,
  });
  const config = app.get<ConfigService<EnvConfig, true>>(ConfigService);
  const isProduction = config.get('NODE_ENV', { infer: true }) === 'production';

  app.useLogger(app.get(Logger));
  app.enableShutdownHooks();

  // Dev-only: colorful request logging at Fastify level (before guards/interceptors).
  // Runs for EVERY request including 401s, rate-limits, etc.
  if (!isProduction) registerDevRequestLogger(app.getHttpAdapter().getInstance());

  await configureHttpApp(app);

  if (!isProduction) {
    await setupSwagger(app);
  }

  const port = config.get('PORT', { infer: true });
  await app.listen(port, config.get('HOST', { infer: true }));
  app.get(Logger).log(`API listening at: ${await app.getUrl()}`);
}

void bootstrap().catch((error: unknown) => reportFatalError(error, 'nestjs-fastify-api'));
