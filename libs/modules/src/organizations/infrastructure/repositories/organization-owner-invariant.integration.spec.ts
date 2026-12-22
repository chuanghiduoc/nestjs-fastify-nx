import { Client } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createMigratedTestDatabase, DatabaseCleaner } from '@nestjs-fastify-nx/testing';
import type { TestDatabase } from '@nestjs-fastify-nx/testing';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import { SYSTEM_ROLES } from '@nestjs-fastify-nx/shared';

const OWNER_RETAINED = 'members_owner_retained';
const RESTRICT_VIOLATION = '23001';
const PURGE_ROLE = 'purge_probe';
const PURGE_PASSWORD = 'purge-probe-password';

describe('organization owner invariant (integration)', () => {
  let database: TestDatabase;
  let prisma: PrismaService;
  let cleaner: DatabaseCleaner;
  let databaseUrl: string;
  let organizationId: string;

  async function connect(url: string): Promise<Client> {
    const client = new Client({ connectionString: url });
    await client.connect();
    return client;
  }

  async function addMember(name: string, role: string): Promise<string> {
    const user = await prisma.db.user.create({ data: { name, email: `${name}@owners.test` } });
    await prisma.db.member.create({ data: { organizationId, userId: user.id, role } });
    return user.id;
  }

  async function roleOf(userId: string): Promise<string | undefined> {
    const member = await prisma.db.member.findUnique({
      where: { organizationId_userId: { organizationId, userId } },
    });
    return member?.role;
  }

  const setRole = (userId: string, role: string) =>
    prisma.db.member.updateMany({ where: { organizationId, userId }, data: { role } });

  const refusedByOwnerRule = {
    meta: { driverAdapterError: { cause: { constraint: { index: OWNER_RETAINED } } } },
  };

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    databaseUrl = database.url;
    process.env['DATABASE_URL'] = databaseUrl;
    prisma = new PrismaService();
    await prisma.onModuleInit();
    cleaner = new DatabaseCleaner(prisma.db);

    const admin = await connect(databaseUrl);
    try {
      await admin.query(`CREATE ROLE ${PURGE_ROLE} LOGIN PASSWORD '${PURGE_PASSWORD}'`);
      await admin.query(`GRANT USAGE ON SCHEMA public TO ${PURGE_ROLE}`);
      await admin.query(`GRANT SELECT, DELETE ON TABLE "users" TO ${PURGE_ROLE}`);
      await admin.query(
        `GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "outbox_events" TO ${PURGE_ROLE}`,
      );
      await admin.query(`GRANT SELECT ON TABLE "organizations" TO ${PURGE_ROLE}`);
    } finally {
      await admin.end();
    }
  }, 90_000);

  afterAll(async () => {
    await prisma?.onApplicationShutdown();
    await database?.drop();
  });

  beforeEach(async () => {
    await cleaner.truncateAll();
    const organization = await prisma.db.organization.create({
      data: { name: 'Owners', slug: 'owners' },
    });
    organizationId = organization.id;
  });

  it('refuses to demote the only owner while other members remain', async () => {
    const owner = await addMember('owner', SYSTEM_ROLES.OWNER);
    await addMember('colleague', SYSTEM_ROLES.ADMIN);

    await expect(setRole(owner, SYSTEM_ROLES.ADMIN)).rejects.toMatchObject(refusedByOwnerRule);
    expect(await roleOf(owner)).toBe(SYSTEM_ROLES.OWNER);
  });

  it('refuses to remove the only owner while other members remain', async () => {
    const owner = await addMember('owner', SYSTEM_ROLES.OWNER);
    await addMember('colleague', SYSTEM_ROLES.MEMBER);

    await expect(
      prisma.db.member.deleteMany({ where: { organizationId, userId: owner } }),
    ).rejects.toMatchObject(refusedByOwnerRule);
    expect(await roleOf(owner)).toBe(SYSTEM_ROLES.OWNER);
  });

  it('refuses to delete the user who is the only owner while other members remain', async () => {
    const owner = await addMember('owner', SYSTEM_ROLES.OWNER);
    await addMember('colleague', SYSTEM_ROLES.ADMIN);

    await expect(prisma.db.user.deleteMany({ where: { id: owner } })).rejects.toMatchObject(
      refusedByOwnerRule,
    );
    expect(await prisma.db.user.count({ where: { id: owner } })).toBe(1);
  });

  it('lets an owner step down when another owner remains', async () => {
    const first = await addMember('first', SYSTEM_ROLES.OWNER);
    await addMember('second', `${SYSTEM_ROLES.ADMIN}, ${SYSTEM_ROLES.OWNER}`);

    await setRole(first, SYSTEM_ROLES.MEMBER);

    expect(await roleOf(first)).toBe(SYSTEM_ROLES.MEMBER);
  });

  it('lets the only member of an organization change role or leave', async () => {
    const solo = await addMember('solo', SYSTEM_ROLES.OWNER);

    await setRole(solo, SYSTEM_ROLES.VIEWER);
    await setRole(solo, SYSTEM_ROLES.OWNER);
    await prisma.db.user.delete({ where: { id: solo } });

    expect(await prisma.db.member.count({ where: { organizationId } })).toBe(0);
  });

  it('lets every member go in one statement and lets the organization be deleted', async () => {
    await addMember('owner', SYSTEM_ROLES.OWNER);
    await addMember('colleague', SYSTEM_ROLES.ADMIN);

    await prisma.db.member.deleteMany({ where: { organizationId } });
    await addMember('next-owner', SYSTEM_ROLES.OWNER);
    await addMember('next-colleague', SYSTEM_ROLES.MEMBER);
    await prisma.db.organization.delete({ where: { id: organizationId } });

    expect(await prisma.db.member.count()).toBe(0);
  });

  it('cancels pending invitations when the last member of an organization goes', async () => {
    const solo = await addMember('solo', SYSTEM_ROLES.OWNER);
    const formerMember = await prisma.db.user.create({
      data: { name: 'former', email: 'former@owners.test' },
    });
    const invitation = { organizationId, inviterId: formerMember.id, role: SYSTEM_ROLES.MEMBER };
    const expiresAt = new Date(Date.now() + 60_000);
    await prisma.db.invitation.createMany({
      data: [
        { ...invitation, email: 'pending@owners.test', status: 'pending', expiresAt },
        { ...invitation, email: 'accepted@owners.test', status: 'accepted', expiresAt },
      ],
    });

    await prisma.db.user.delete({ where: { id: solo } });

    const remaining = await prisma.db.invitation.findMany({ where: { organizationId } });
    expect(remaining.map((row) => row.status)).toEqual(['accepted']);
  });

  describe('API keys of the organization', () => {
    const ALREADY_REVOKED = new Date('2026-01-01T00:00:00.000Z');

    async function addKey(
      name: string,
      createdById: string,
      revokedAt: Date | null = null,
    ): Promise<void> {
      await prisma.db.apiKey.create({
        data: {
          organizationId,
          name,
          prefix: 'sk_test',
          keyHash: name,
          scopes: [],
          createdById,
          revokedAt,
        },
      });
    }

    async function revocations(): Promise<Record<string, Date | null>> {
      const keys = await prisma.db.apiKey.findMany();
      return Object.fromEntries(keys.map((key) => [key.name, key.revokedAt]));
    }

    it('are revoked when the last member goes, and earlier revocations keep their date', async () => {
      const solo = await addMember('solo', SYSTEM_ROLES.OWNER);
      await addKey('live', solo);
      await addKey('old', solo, ALREADY_REVOKED);

      await prisma.db.user.delete({ where: { id: solo } });

      expect(await revocations()).toEqual({ live: expect.any(Date), old: ALREADY_REVOKED });
    });

    it('are revoked when every member goes in one statement', async () => {
      const owner = await addMember('owner', SYSTEM_ROLES.OWNER);
      await addMember('colleague', SYSTEM_ROLES.ADMIN);
      await addKey('live', owner);

      await prisma.db.member.deleteMany({ where: { organizationId } });

      expect(await revocations()).toEqual({ live: expect.any(Date) });
    });

    it('are revoked when the last member is no longer an owner', async () => {
      const solo = await addMember('solo', SYSTEM_ROLES.OWNER);
      await setRole(solo, SYSTEM_ROLES.VIEWER);
      await addKey('live', solo);

      await prisma.db.user.delete({ where: { id: solo } });

      expect(await revocations()).toEqual({ live: expect.any(Date) });
    });

    it('stay valid when another owner remains or the only member changes role', async () => {
      const first = await addMember('first', SYSTEM_ROLES.OWNER);
      const second = await addMember('second', SYSTEM_ROLES.OWNER);
      await addKey('live', first);

      const viewer = await addMember('viewer', SYSTEM_ROLES.VIEWER);
      await prisma.db.user.delete({ where: { id: viewer } });
      await prisma.db.user.delete({ where: { id: first } });
      await setRole(second, SYSTEM_ROLES.VIEWER);

      expect(await revocations()).toEqual({ live: null });
    });
  });

  it('accepts a handover that names the new owner in the same transaction', async () => {
    const owner = await addMember('owner', SYSTEM_ROLES.OWNER);
    const successor = await addMember('successor', SYSTEM_ROLES.ADMIN);

    await prisma.db.$transaction([
      prisma.db.member.updateMany({
        where: { organizationId, userId: owner },
        data: { role: SYSTEM_ROLES.MEMBER },
      }),
      prisma.db.member.updateMany({
        where: { organizationId, userId: successor },
        data: { role: SYSTEM_ROLES.OWNER },
      }),
    ]);

    expect(await roleOf(successor)).toBe(SYSTEM_ROLES.OWNER);
  });

  it('keeps one owner when two owners step down in overlapping transactions', async () => {
    const first = await addMember('first', SYSTEM_ROLES.OWNER);
    const second = await addMember('second', SYSTEM_ROLES.OWNER);
    const stepDown = `UPDATE "members" SET "role" = 'admin' WHERE "organizationId" = $1 AND "userId" = $2`;
    const one = await connect(databaseUrl);
    const two = await connect(databaseUrl);
    try {
      await one.query('BEGIN');
      await two.query('BEGIN');
      await one.query(stepDown, [organizationId, first]);
      await two.query(stepDown, [organizationId, second]);

      await one.query('COMMIT');
      await expect(two.query('COMMIT')).rejects.toMatchObject({
        code: RESTRICT_VIOLATION,
        constraint: OWNER_RETAINED,
      });
    } finally {
      await one.end();
      await two.end();
    }

    expect(await roleOf(first)).toBe(SYSTEM_ROLES.ADMIN);
    expect(await roleOf(second)).toBe(SYSTEM_ROLES.OWNER);
  });

  describe('for a role that may only delete users', () => {
    let purge: Client;

    beforeEach(async () => {
      const url = new URL(databaseUrl);
      url.username = PURGE_ROLE;
      url.password = PURGE_PASSWORD;
      purge = await connect(url.toString());
    });

    afterEach(async () => {
      await purge.end();
    });

    it('still refuses the only owner of an organization with other members', async () => {
      const owner = await addMember('owner', SYSTEM_ROLES.OWNER);
      await addMember('colleague', SYSTEM_ROLES.ADMIN);

      await expect(
        purge.query(`DELETE FROM "users" WHERE "id" = $1`, [owner]),
      ).rejects.toMatchObject({ code: RESTRICT_VIOLATION, constraint: OWNER_RETAINED });
    });

    it('deletes an owner whose organization has no other member and revokes its keys', async () => {
      const solo = await addMember('solo', SYSTEM_ROLES.OWNER);
      await prisma.db.apiKey.create({
        data: {
          organizationId,
          name: 'live',
          prefix: 'sk_test',
          keyHash: 'live',
          scopes: [],
          createdById: solo,
        },
      });

      const result = await purge.query(`DELETE FROM "users" WHERE "id" = $1`, [solo]);

      expect(result.rowCount).toBe(1);
      expect(await prisma.db.apiKey.count({ where: { revokedAt: null } })).toBe(0);
    });
  });
});

describe('user status timestamp (integration)', () => {
  let database: TestDatabase;
  let prisma: PrismaService;

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    const databaseUrl = database.url;
    process.env['DATABASE_URL'] = databaseUrl;
    prisma = new PrismaService();
    await prisma.onModuleInit();
  }, 90_000);

  afterAll(async () => {
    await prisma?.onApplicationShutdown();
    await database?.drop();
  });

  async function backdated(email: string): Promise<{ id: string; stamp: Date }> {
    const stamp = new Date('2020-01-01T00:00:00.000Z');
    const user = await prisma.db.user.create({
      data: { name: email, email, statusChangedAt: stamp, updatedAt: stamp },
    });
    return { id: user.id, stamp };
  }

  it('restarts the clock when the status changes, even through raw SQL', async () => {
    const { id, stamp } = await backdated('raw@status.test');

    await prisma.db.$executeRaw`UPDATE "users" SET "status" = 'INACTIVE' WHERE "id" = ${id}::uuid`;

    const user = await prisma.db.user.findUniqueOrThrow({ where: { id } });
    expect(user.updatedAt).toEqual(stamp);
    expect(user.statusChangedAt.getTime()).toBeGreaterThan(Date.now() - 60_000);
  });

  it('leaves the clock alone when another column changes', async () => {
    const { id, stamp } = await backdated('rename@status.test');

    await prisma.db.user.update({ where: { id }, data: { name: 'Renamed', status: 'ACTIVE' } });

    const user = await prisma.db.user.findUniqueOrThrow({ where: { id } });
    expect(user.statusChangedAt).toEqual(stamp);
  });
});
