import { AsyncLocalStorage } from 'node:async_hooks';
import { Client } from 'pg';
import { ClsService } from 'nestjs-cls';
import { beforeEach, describe, expect, it } from 'vitest';
import { REQUEST_CONTEXT_KEYS, type RequestContextStore } from '@nestjs-fastify-nx/core';
import { createMigratedTestDatabase } from '@nestjs-fastify-nx/testing';
import type { TestDatabase } from '@nestjs-fastify-nx/testing';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import { PERMISSIONS, SYSTEM_ROLES } from '@nestjs-fastify-nx/shared';
import { PostgresPbacAdapter } from './postgres-pbac.adapter';
import {
  describeAuthorizationConformance,
  CONFORMANCE_IDS,
} from '../testing/authorization-conformance';

const NO_PERMISSIONS = '{}';

let database: TestDatabase | undefined;
let admin: Client | undefined;
let prisma: PrismaService | undefined;

async function bootstrap(): Promise<{ admin: Client; prisma: PrismaService }> {
  if (!database) {
    database = await createMigratedTestDatabase();
    const dbUrl = database.url;
    process.env['DATABASE_URL'] = dbUrl;

    admin = new Client({ connectionString: dbUrl });
    await admin.connect();

    prisma = new PrismaService();
    await prisma.onModuleInit();
  }
  return { admin: admin as Client, prisma: prisma as PrismaService };
}

describeAuthorizationConformance({
  name: 'PostgresPbacAdapter',
  async create() {
    const { admin: db, prisma: prismaService } = await bootstrap();

    await db.query('TRUNCATE organization_roles, members, organizations, users CASCADE');

    for (const [key, id] of Object.entries(CONFORMANCE_IDS)) {
      if (['orgA', 'orgB', 'file'].includes(key)) continue;
      await db.query(
        'INSERT INTO users (id, name, email, "updatedAt") VALUES ($1, $2, $3, NOW())',
        [id, key, `${key}@conformance.local`],
      );
    }
    await db.query('INSERT INTO organizations (id, name, slug) VALUES ($1, $2, $3), ($4, $5, $6)', [
      CONFORMANCE_IDS.orgA,
      'Org A',
      'org-a',
      CONFORMANCE_IDS.orgB,
      'Org B',
      'org-b',
    ]);

    return {
      authorization: new PostgresPbacAdapter(prismaService),
      async grantRoles(organizationId, userId, roles) {
        await db.query(
          `INSERT INTO organization_roles ("organizationId", role, permission)
           SELECT $1, name, $3 FROM unnest($2::text[]) AS name WHERE name <> ALL ($4::text[])
           ON CONFLICT ("organizationId", role) DO NOTHING`,
          [organizationId, roles, NO_PERMISSIONS, Object.values(SYSTEM_ROLES)],
        );
        await db.query(
          `INSERT INTO members ("organizationId", "userId", role) VALUES ($1, $2, $3)
           ON CONFLICT ("organizationId", "userId") DO UPDATE SET role = EXCLUDED.role`,
          [organizationId, userId, roles.join(',')],
        );
      },
      async defineCustomRole(organizationId, role, permissions) {
        const byResource: Record<string, string[]> = {};
        for (const permission of permissions) {
          const [resource, action] = permission.split(':');
          if (!resource || !action) continue;
          (byResource[resource] ??= []).push(action);
        }
        await db.query(
          `INSERT INTO organization_roles ("organizationId", role, permission) VALUES ($1, $2, $3)
           ON CONFLICT ("organizationId", role) DO UPDATE SET permission = EXCLUDED.permission`,
          [organizationId, role, JSON.stringify(byResource)],
        );
      },
    };
  },
});

describe('PostgresPbacAdapter request memo', () => {
  const { orgA, orgB, member } = CONFORMANCE_IDS;
  const caller = { type: 'user', userId: member, organizationId: orgA } as const;
  let db: Client;
  let adapter: PostgresPbacAdapter;
  let cls: ClsService<RequestContextStore>;

  async function setRole(role: string): Promise<void> {
    await db.query('UPDATE members SET role = $3 WHERE "organizationId" = $1 AND "userId" = $2', [
      orgA,
      member,
      role,
    ]);
  }

  async function canDeleteOrganization(): Promise<boolean> {
    return (await adapter.check(caller, PERMISSIONS.ORGANIZATION_DELETE)).allowed;
  }

  beforeEach(async () => {
    const booted = await bootstrap();
    db = booted.admin;
    cls = new ClsService<RequestContextStore>(new AsyncLocalStorage());
    adapter = new PostgresPbacAdapter(booted.prisma, cls);
    await db.query('TRUNCATE organization_roles, members, organizations, users CASCADE');
    await db.query('INSERT INTO users (id, name, email, "updatedAt") VALUES ($1, $2, $3, NOW())', [
      member,
      'member',
      'member@memo.local',
    ]);
    await db.query('INSERT INTO organizations (id, name, slug) VALUES ($1, $2, $3), ($4, $5, $6)', [
      orgA,
      'Org A',
      'org-a',
      orgB,
      'Org B',
      'org-b',
    ]);
    await db.query('INSERT INTO members ("organizationId", "userId", role) VALUES ($1, $2, $3)', [
      orgA,
      member,
      SYSTEM_ROLES.OWNER,
    ]);
  });

  it('keeps the membership it read for the rest of the request', async () => {
    await cls.run(async () => {
      expect(await canDeleteOrganization()).toBe(true);
      await setRole(SYSTEM_ROLES.MEMBER);
      expect(await canDeleteOrganization()).toBe(true);
    });
  });

  it('reads the membership again in the next request', async () => {
    await cls.run(async () => {
      expect(await canDeleteOrganization()).toBe(true);
    });
    await setRole(SYSTEM_ROLES.MEMBER);
    await cls.run(async () => {
      expect(await canDeleteOrganization()).toBe(false);
    });
  });

  it('reads the membership on every call outside a request', async () => {
    expect(await canDeleteOrganization()).toBe(true);
    await setRole(SYSTEM_ROLES.MEMBER);
    expect(await canDeleteOrganization()).toBe(false);
  });

  it('uses the role the session guard read for the same caller and organization', async () => {
    await setRole(SYSTEM_ROLES.MEMBER);
    await cls.run(async () => {
      cls.set(REQUEST_CONTEXT_KEYS.userId, member);
      cls.set(REQUEST_CONTEXT_KEYS.organizationId, orgA);
      cls.set(REQUEST_CONTEXT_KEYS.memberRole, SYSTEM_ROLES.OWNER);
      expect(await canDeleteOrganization()).toBe(true);
    });
  });

  it('ignores the session guard role when it was read for another organization', async () => {
    await setRole(SYSTEM_ROLES.MEMBER);
    await cls.run(async () => {
      cls.set(REQUEST_CONTEXT_KEYS.userId, member);
      cls.set(REQUEST_CONTEXT_KEYS.organizationId, orgB);
      cls.set(REQUEST_CONTEXT_KEYS.memberRole, SYSTEM_ROLES.OWNER);
      expect(await canDeleteOrganization()).toBe(false);
    });
  });
});
