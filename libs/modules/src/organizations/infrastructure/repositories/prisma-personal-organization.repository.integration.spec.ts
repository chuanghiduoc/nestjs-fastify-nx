import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createMigratedTestDatabase, DatabaseCleaner } from '@nestjs-fastify-nx/testing';
import type { TestDatabase } from '@nestjs-fastify-nx/testing';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import { DOMAIN_EVENTS, SYSTEM_ROLES } from '@nestjs-fastify-nx/shared';
import { z } from 'zod';
import { EnsurePersonalOrganizationCommand } from '../../application/commands/ensure-personal-organization';
import { EnsurePersonalOrganizationHandler } from '../../application/commands/ensure-personal-organization';
import { UserDirectory } from '../../../users/application/user-directory';
import { PrismaUserRepository } from '../../../users/infrastructure/repositories/prisma-user.repository';
import { PrismaPersonalOrganizationRepository } from './prisma-personal-organization.repository';
import {
  organizationCreatedPayloadSchema,
  organizationMemberAddedPayloadSchema,
} from '../../contract';

function triggerPayload(envelope: unknown): unknown {
  const parsed = z.object({ payload: z.unknown() }).parse(envelope);
  return parsed.payload;
}

describe('personal organization provisioning (integration)', () => {
  let database: TestDatabase;
  let prisma: PrismaService;
  let cleaner: DatabaseCleaner;
  let handler: EnsurePersonalOrganizationHandler;
  let userId: string;

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    const dbUrl = database.url;
    process.env['DATABASE_URL'] = dbUrl;
    prisma = new PrismaService();
    await prisma.onModuleInit();
    cleaner = new DatabaseCleaner(prisma.db);
    handler = new EnsurePersonalOrganizationHandler(
      new PrismaPersonalOrganizationRepository(prisma),
      new UserDirectory(new PrismaUserRepository(prisma)),
    );
  }, 90_000);

  afterAll(async () => {
    await prisma?.onApplicationShutdown();
    await database?.drop();
  });

  beforeEach(async () => {
    await cleaner.truncateAll();
    const user = await prisma.db.user.create({
      data: { name: '  Workspace Owner  ', email: 'owner@provisioning.local' },
    });
    userId = user.id;
  });

  it('creates an owner membership and exactly one event for each new resource', async () => {
    const id = await handler.execute(new EnsurePersonalOrganizationCommand(userId));
    const organization = await prisma.db.organization.findUniqueOrThrow({ where: { id } });
    expect(organization.name).toBe('Workspace Owner');
    expect(organization.slug).toMatch(/^ws-[a-f0-9]{32}$/);
    expect(organization.slug).not.toContain(userId.replace(/-/g, ''));
    expect(await prisma.db.member.findMany({ where: { userId } })).toEqual([
      expect.objectContaining({ organizationId: id, role: SYSTEM_ROLES.OWNER }),
    ]);
    const events = await prisma.db.outboxEvent.findMany({ where: { organizationId: id } });
    expect(events.map((event) => event.eventType).sort()).toEqual(
      [DOMAIN_EVENTS.ORGANIZATIONS_CREATED, DOMAIN_EVENTS.ORGANIZATIONS_MEMBER_ADDED].sort(),
    );
  });

  it('stores trigger payloads that satisfy the published organization contract', async () => {
    const id = await handler.execute(new EnsurePersonalOrganizationCommand(userId));
    const events = await prisma.db.outboxEvent.findMany({ where: { organizationId: id } });
    const payloadOf = (eventType: string): unknown =>
      triggerPayload(events.find((event) => event.eventType === eventType)?.payload);

    expect(
      organizationCreatedPayloadSchema.parse(payloadOf(DOMAIN_EVENTS.ORGANIZATIONS_CREATED)),
    ).toEqual({ name: 'Workspace Owner', slug: expect.stringMatching(/^ws-/) });
    expect(
      organizationMemberAddedPayloadSchema.parse(
        payloadOf(DOMAIN_EVENTS.ORGANIZATIONS_MEMBER_ADDED),
      ),
    ).toEqual({ userId, role: SYSTEM_ROLES.OWNER });
  });

  it('uses the email local part when the display name is blank', async () => {
    await prisma.db.user.update({ where: { id: userId }, data: { name: '  ' } });
    const id = await handler.execute(new EnsurePersonalOrganizationCommand(userId));
    expect(await prisma.db.organization.findUnique({ where: { id } })).toMatchObject({
      name: 'owner',
    });
  });

  it('reuses the earliest membership even when the user is not its owner', async () => {
    const first = await prisma.db.organization.create({ data: { name: 'First', slug: 'first' } });
    const second = await prisma.db.organization.create({
      data: { name: 'Second', slug: 'second' },
    });
    await prisma.db.member.createMany({
      data: [
        {
          userId,
          organizationId: first.id,
          role: SYSTEM_ROLES.MEMBER,
          createdAt: new Date('2026-01-01'),
        },
        {
          userId,
          organizationId: second.id,
          role: SYSTEM_ROLES.OWNER,
          createdAt: new Date('2026-02-01'),
        },
      ],
    });
    expect(await handler.execute(new EnsurePersonalOrganizationCommand(userId))).toBe(first.id);
    expect(await prisma.db.organization.count()).toBe(2);
  });

  it('serializes simultaneous first sessions without duplicate organizations or events', async () => {
    const ids = await Promise.all(
      Array.from({ length: 5 }, () =>
        handler.execute(new EnsurePersonalOrganizationCommand(userId)),
      ),
    );
    expect(new Set(ids).size).toBe(1);
    expect(await prisma.db.organization.count()).toBe(1);
    expect(await prisma.db.member.count({ where: { userId } })).toBe(1);
    expect(await prisma.db.outboxEvent.count({ where: { organizationId: ids[0] } })).toBe(2);
  });

  it('rolls back membership, organization and their events with the enclosing transaction', async () => {
    await expect(
      prisma.transaction(async () => {
        await handler.execute(new EnsurePersonalOrganizationCommand(userId));
        throw new Error('abort provisioning');
      }),
    ).rejects.toThrow('abort provisioning');
    expect(await prisma.db.organization.count()).toBe(0);
    expect(await prisma.db.member.count({ where: { userId } })).toBe(0);
    expect(
      await prisma.db.outboxEvent.count({
        where: {
          eventType: {
            in: [DOMAIN_EVENTS.ORGANIZATIONS_CREATED, DOMAIN_EVENTS.ORGANIZATIONS_MEMBER_ADDED],
          },
        },
      }),
    ).toBe(0);
  });
});
