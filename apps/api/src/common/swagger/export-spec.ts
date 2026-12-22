import 'reflect-metadata';
// MUST be first: sets placeholder env before CodegenAppModule loads, because its
// `ConfigModule.forRoot({ validate })` runs `validateConfig(process.env)` at module
// load. Inline statements can't do this — imports hoist above them. See codegen-env.ts.
import './codegen-env';

// The spec exporter only needs the DI graph for swagger introspection — no
// Redis traffic is required. BullMQ Queue / throttler still open
// sockets on import; when CI runs codegen without a Redis service they spam
// stderr with ECONNREFUSED loops. Silence ONLY those specific noises; any
// other stderr write (including the final `Failed to export spec:` message
// emitted by exportSpec's catch handler) still passes through.
const origStderrWrite = process.stderr.write.bind(process.stderr);
const REDIS_NOISE = /ECONNREFUSED|ioredis error|\[Better Auth\]/;
type StderrWriteArgs = Parameters<typeof process.stderr.write>;
const chunkText = (chunk: unknown): string => {
  if (typeof chunk === 'string') return chunk;
  return Buffer.isBuffer(chunk) ? chunk.toString() : '';
};
process.stderr.write = ((...args: StderrWriteArgs): boolean => {
  if (REDIS_NOISE.test(chunkText(args[0]))) return true;
  return origStderrWrite(...args);
}) as typeof process.stderr.write;

// Swallow Redis connection failures (codegen has no Redis service); the spec
// only needs the DI graph. Any other fault still fails the build.
const isRedisConnectionError = (err: unknown): boolean => {
  const parts = [String((err as Error)?.message ?? err), (err as { code?: string })?.code ?? ''];
  const nested = (err as { errors?: { message?: string; code?: string }[] }).errors;
  if (Array.isArray(nested))
    parts.push(...nested.map((e) => `${e?.message ?? ''} ${e?.code ?? ''}`));
  return /ECONNREFUSED|ioredis/i.test(parts.join(' '));
};
const safeErrorName = (err: unknown): string =>
  err instanceof Error && /^[A-Za-z0-9_.:-]{1,80}$/.test(err.name) ? err.name : 'Error';
process.on('uncaughtException', (err) => {
  if (isRedisConnectionError(err)) return;
  origStderrWrite(`Uncaught exception during spec export: ${safeErrorName(err)}\n`);
  process.exit(1);
});
process.on('unhandledRejection', (reason) => {
  if (isRedisConnectionError(reason)) return;
  origStderrWrite(`Unhandled rejection during spec export: ${safeErrorName(reason)}\n`);
  process.exit(1);
});

import { NestFactory } from '@nestjs/core';
import { ValidationPipe, VersioningType } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import { GLOBAL_PREFIX, GLOBAL_PREFIX_EXCLUDES } from '../http/global-prefix';

const noConnect = (): Promise<void> => Promise.resolve();
PrismaService.prototype.onModuleInit = noConnect;
PrismaService.prototype.onApplicationShutdown = noConnect;

import { CodegenAppModule } from './codegen-app.module';
import { AUTH_PATH_PREFIX, buildSwaggerDocument } from './swagger.config';
import * as fs from 'node:fs';
import * as path from 'node:path';

async function exportSpec(): Promise<void> {
  const app = await NestFactory.create<NestFastifyApplication>(
    CodegenAppModule,
    new FastifyAdapter(),
    { logger: false, abortOnError: false },
  );
  app.setGlobalPrefix(GLOBAL_PREFIX, { exclude: [...GLOBAL_PREFIX_EXCLUDES] });
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
  app.useGlobalPipes(
    new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }),
  );

  await app.init();

  const document = await buildSwaggerDocument(app);
  if (!Object.keys(document.paths).some((route) => route.startsWith(`${AUTH_PATH_PREFIX}/`))) {
    throw new Error('The OpenAPI document has no Better Auth routes');
  }
  const outputDir = path.join(process.cwd(), 'dist', 'swagger');
  fs.mkdirSync(outputDir, { recursive: true });
  fs.writeFileSync(path.join(outputDir, 'openapi.json'), JSON.stringify(document, null, 2));

  process.stdout.write('OpenAPI spec exported to dist/swagger/openapi.json\n');
  await app.close();
}

exportSpec().catch((err) => {
  process.stderr.write(`Failed to export spec: ${safeErrorName(err)}\n`);
  process.exit(1);
});
