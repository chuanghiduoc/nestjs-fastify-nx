import { afterEach, beforeAll, afterAll, describe, expect, it, vi } from 'vitest';
import {
  createMigratedTestDatabase,
  schedulerRoleUrl,
  type TestDatabase,
} from '@nestjs-fastify-nx/testing';
import { PrismaService } from './prisma.service';
import { RowSecurityCheckService } from './row-security-check.service';

const REFUSED = /row-level security does not bind/;

describe('RowSecurityCheckService', () => {
  let database: TestDatabase;

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  afterAll(async () => {
    await database.drop();
  });

  function urlOf(role: string): string {
    const url = new URL(schedulerRoleUrl(database.url));
    url.username = role;
    return url.toString();
  }

  async function start(primaryUrl: string, replicaUrl = ''): Promise<string> {
    vi.stubEnv('DATABASE_URL', primaryUrl);
    vi.stubEnv('DATABASE_REPLICA_URL', replicaUrl);
    vi.stubEnv('NODE_ENV', 'production');
    const prisma = new PrismaService();
    await prisma.onModuleInit();
    try {
      await new RowSecurityCheckService(prisma).onModuleInit();
      return 'started';
    } catch (error) {
      return (error as Error).message;
    } finally {
      await prisma.onApplicationShutdown();
    }
  }

  it.each(['api_user', 'worker_user'])('lets %s start', async (role) => {
    await expect(start(urlOf(role))).resolves.toBe('started');
  });

  it('refuses the schema owner and scheduler_user', async () => {
    await expect(start(database.url)).resolves.toMatch(REFUSED);
    await expect(start(urlOf('scheduler_user'))).resolves.toMatch(REFUSED);
  });

  it('refuses a replica that connects as the schema owner', async () => {
    await expect(start(urlOf('api_user'), database.url)).resolves.toMatch(REFUSED);
  });
});
