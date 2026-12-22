import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { ClsService } from 'nestjs-cls';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { REQUEST_CONTEXT_KEYS } from '@nestjs-fastify-nx/core';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import { SYSTEM_ROLES, USER_STATUS, generateId } from '@nestjs-fastify-nx/shared';
import { createMigratedTestDatabase, type TestDatabase } from '@nestjs-fastify-nx/testing';
import type { BetterAuthInstance } from './better-auth.config';
import { BetterAuthGuard } from './better-auth.guard';

const USER_ID = generateId();
const ORGANIZATION_ID = generateId();
const FOREIGN_ORGANIZATION_ID = generateId();
const OWN_TEAM_ID = generateId();
const UNJOINED_TEAM_ID = generateId();
const FOREIGN_TEAM_ID = generateId();

interface ActiveScope {
  readonly activeOrganizationId?: string;
  readonly activeTeamId?: string;
}

class Route {
  static handle(this: void): void {
    return undefined;
  }
}

describe('BetterAuthGuard active scope (integration)', () => {
  let database: TestDatabase;
  let prisma: PrismaService;

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    process.env['DATABASE_URL'] = database.url;
    prisma = new PrismaService();
    await prisma.onModuleInit();
    await prisma.db.user.create({
      data: { id: USER_ID, name: 'Ada', email: 'ada@guard.local' },
    });
    await prisma.db.organization.createMany({
      data: [
        { id: ORGANIZATION_ID, name: 'Own', slug: 'own' },
        { id: FOREIGN_ORGANIZATION_ID, name: 'Foreign', slug: 'foreign' },
      ],
    });
    await prisma.db.member.create({
      data: { organizationId: ORGANIZATION_ID, userId: USER_ID, role: SYSTEM_ROLES.OWNER },
    });
    await prisma.db.team.createMany({
      data: [
        { id: OWN_TEAM_ID, name: 'Joined', organizationId: ORGANIZATION_ID },
        { id: UNJOINED_TEAM_ID, name: 'Unjoined', organizationId: ORGANIZATION_ID },
        { id: FOREIGN_TEAM_ID, name: 'Foreign', organizationId: FOREIGN_ORGANIZATION_ID },
      ],
    });
    await prisma.db.teamMember.createMany({
      data: [
        { teamId: OWN_TEAM_ID, userId: USER_ID },
        { teamId: FOREIGN_TEAM_ID, userId: USER_ID },
      ],
    });
  }, 90_000);

  afterAll(async () => {
    await prisma?.onApplicationShutdown();
    await database?.drop();
  });

  async function resolve(scope: ActiveScope) {
    const request: { headers: object; user?: Record<string, unknown> } = { headers: {} };
    const seeded = new Map<string, unknown>();
    const getSession = vi.fn().mockResolvedValue({
      headers: new Headers(),
      response: {
        user: { id: USER_ID, name: 'Ada', role: 'USER', status: USER_STATUS.ACTIVE },
        session: { id: generateId(), ...scope },
      },
    });
    const guard = new BetterAuthGuard(
      { api: { getSession } } as unknown as BetterAuthInstance,
      new Reflector(),
      {
        isActive: () => true,
        set: (key: string, value: unknown) => seeded.set(key, value),
      } as unknown as ClsService,
      prisma,
    );
    await guard.canActivate({
      getHandler: () => Route.handle,
      getClass: () => Route,
      getType: () => 'http',
      switchToHttp: () => ({ getRequest: () => request }),
    } as unknown as ExecutionContext);
    return {
      organizationId: request.user?.['organizationId'],
      teamId: request.user?.['teamId'],
      memberRole: seeded.get(REQUEST_CONTEXT_KEYS.memberRole),
      tenant: seeded.get(REQUEST_CONTEXT_KEYS.organizationId),
    };
  }

  it('keeps the organization, the team and the role of a current member', async () => {
    await expect(
      resolve({ activeOrganizationId: ORGANIZATION_ID, activeTeamId: OWN_TEAM_ID }),
    ).resolves.toEqual({
      organizationId: ORGANIZATION_ID,
      teamId: OWN_TEAM_ID,
      memberRole: SYSTEM_ROLES.OWNER,
      tenant: ORGANIZATION_ID,
    });
  });

  it('drops the scope of an organization that the user does not belong to', async () => {
    await expect(
      resolve({ activeOrganizationId: FOREIGN_ORGANIZATION_ID, activeTeamId: FOREIGN_TEAM_ID }),
    ).resolves.toEqual({
      organizationId: undefined,
      teamId: undefined,
      memberRole: undefined,
      tenant: undefined,
    });
  });

  it.each([
    ['belongs to another organization', FOREIGN_TEAM_ID],
    ['does not include the user', UNJOINED_TEAM_ID],
  ])('drops a team that %s', async (_name, activeTeamId) => {
    await expect(
      resolve({ activeOrganizationId: ORGANIZATION_ID, activeTeamId }),
    ).resolves.toMatchObject({ organizationId: ORGANIZATION_ID, teamId: undefined });
  });
});
