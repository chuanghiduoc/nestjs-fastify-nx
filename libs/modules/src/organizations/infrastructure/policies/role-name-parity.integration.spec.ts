import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMigratedTestDatabase } from '@nestjs-fastify-nx/testing';
import type { TestDatabase } from '@nestjs-fastify-nx/testing';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import { SYSTEM_ROLES, parseMemberRoles } from '@nestjs-fastify-nx/shared';

const LAST_BMP_CODE_POINT = 65_535;

describe('Role names in SQL and in the code (integration)', () => {
  let database: TestDatabase;
  let prisma: PrismaService;

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    process.env['DATABASE_URL'] = database.url;
    prisma = new PrismaService();
    await prisma.onModuleInit();
  }, 120_000);

  afterAll(async () => {
    await prisma?.onApplicationShutdown();
    await database?.drop();
  });

  it('lose the same characters around a name', async () => {
    const rows = await prisma.db.query(
      prisma.db.raw.sql`
      SELECT code FROM generate_series(1, ${LAST_BMP_CODE_POINT}::int) AS code
       WHERE code NOT BETWEEN 55296 AND 57343
         AND parse_member_roles(${SYSTEM_ROLES.OWNER} || chr(code)) = ARRAY[${SYSTEM_ROLES.OWNER}]
       ORDER BY code`
        .returnsRow({ code: 'pg/int4@1' })
        .build(),
    );
    const lostInCode = Array.from({ length: LAST_BMP_CODE_POINT }, (_, index) => index + 1).filter(
      (code) =>
        parseMemberRoles(`${SYSTEM_ROLES.OWNER}${String.fromCharCode(code)}`).join() ===
        SYSTEM_ROLES.OWNER,
    );

    expect(rows.map(({ code }) => code)).toEqual(lostInCode);
  });
});
