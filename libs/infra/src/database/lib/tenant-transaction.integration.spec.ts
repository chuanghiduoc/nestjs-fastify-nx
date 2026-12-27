import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import {
  apiRoleUrl,
  createMigratedTestDatabase,
  type TestDatabase,
} from '@nestjs-fastify-nx/testing';
import { PrismaService } from './prisma.service';

const ORG_A = '01900000-0000-7000-8000-00000000a101';
const ORG_B = '01900000-0000-7000-8000-00000000b101';

let database: TestDatabase;
let prisma: PrismaService;

beforeAll(async () => {
  database = await createMigratedTestDatabase();
  vi.stubEnv('DATABASE_URL', apiRoleUrl(database.url));
  vi.stubEnv('DATABASE_REPLICA_URL', '');
  prisma = new PrismaService();
  await prisma.onModuleInit();
});

afterAll(async () => {
  await prisma.onApplicationShutdown();
  await database.drop();
  vi.unstubAllEnvs();
});

it('refuses a second organization that joins the same transaction at the same time', async () => {
  const outcomes = await prisma.transaction(() =>
    Promise.allSettled(
      [ORG_A, ORG_B].map((organizationId) =>
        prisma.runInOrganization(organizationId, () =>
          prisma.withTenantContext((client) =>
            client.orm.public.StoredFile.aggregate((rows) => ({ total: rows.count() })).then(
              ({ total }) => total,
            ),
          ),
        ),
      ),
    ),
  );

  expect(outcomes.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
});
