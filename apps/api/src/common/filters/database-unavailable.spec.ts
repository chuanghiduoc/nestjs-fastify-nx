import { createServer, type AddressInfo, type Server } from 'node:net';
import { HttpStatus } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import { normalizeException } from './global-exception.filter';

const CLOSED_PORT = 1;

async function statusOfAQuery(port: number): Promise<number> {
  vi.stubEnv('DATABASE_URL', `postgresql://app:app@127.0.0.1:${port}/app`);
  vi.stubEnv('DATABASE_CONNECTION_TIMEOUT_MS', '200');
  const prisma = new PrismaService();
  try {
    const failure = await prisma.db.orm.public.User.first().catch((error: unknown) => error);
    return normalizeException(failure).status;
  } finally {
    await prisma.onApplicationShutdown();
  }
}

describe('normalizeException with the errors that the driver adapter raises', () => {
  let server: Server | undefined;

  afterEach(() => {
    server?.close();
    vi.unstubAllEnvs();
  });

  it('answers 503 when the database refuses the connection', async () => {
    expect(await statusOfAQuery(CLOSED_PORT)).toBe(HttpStatus.SERVICE_UNAVAILABLE);
  });

  it('answers 503 when the database does not answer in time', async () => {
    server = createServer(() => undefined);
    await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));

    expect(await statusOfAQuery((server.address() as AddressInfo).port)).toBe(
      HttpStatus.SERVICE_UNAVAILABLE,
    );
  });
});
