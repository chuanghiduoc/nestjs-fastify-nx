import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { createMigratedTestDatabase, DatabaseCleaner } from '@nestjs-fastify-nx/testing';
import type { TestDatabase } from '@nestjs-fastify-nx/testing';
import { DOMAIN_EVENTS } from '@nestjs-fastify-nx/shared';
import type { User } from '../../domain/entities/user.entity';
import { UserFactory } from '../../testing/user.factory';
import { PrismaUserRepository } from './prisma-user.repository';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import { z } from 'zod';
import {
  userLoggedInPayloadSchema,
  userLoggedOutPayloadSchema,
  userRegisteredPayloadSchema,
} from '../../contract';

const ONE_DAY_MS = 86_400_000;
const outboxEnvelopeSchema = z.object({ payload: z.unknown() });

describe('PrismaUserRepository (integration)', () => {
  let database: TestDatabase;
  let prismaService: PrismaService;
  let repository: PrismaUserRepository;
  let cleaner: DatabaseCleaner;

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    const dbUrl = database.url;

    process.env['DATABASE_URL'] = dbUrl;

    prismaService = new PrismaService();
    await prismaService.onModuleInit();

    repository = new PrismaUserRepository(prismaService);
    cleaner = new DatabaseCleaner(prismaService.db);
  }, 90_000);

  afterAll(async () => {
    await prismaService?.onApplicationShutdown();
    await database?.drop();
  });

  beforeEach(async () => {
    await cleaner.truncateAll();
    UserFactory.reset();
  });

  async function persist(user: User): Promise<void> {
    const { id, name, role, status, createdAt, updatedAt } = user;
    await prismaService.db.user.create({
      data: { id, name, email: user.email.toString(), role, status, createdAt, updatedAt },
    });
  }

  it('retrieves a user by id', async () => {
    const user = UserFactory.create({ email: 'repo@test.com' });
    await persist(user);

    const found = await repository.findById(user.id);
    if (!found) throw new Error('expected user to be persisted');
    expect(found.email.toString()).toBe('repo@test.com');
  });

  it('stores trigger payloads that satisfy the published users contract', async () => {
    const user = UserFactory.create({ email: 'contract@test.com' });
    await persist(user);
    const session = await prismaService.db.session.create({
      data: {
        userId: user.id,
        token: 'contract-session-token',
        expiresAt: new Date(Date.now() + ONE_DAY_MS),
        ipAddress: '203.0.113.5',
      },
    });
    await prismaService.db.session.delete({ where: { id: session.id } });

    const payloadOf = async (eventType: string): Promise<unknown> => {
      const row = await prismaService.db.outboxEvent.findFirstOrThrow({
        where: { eventType, aggregateId: user.id },
      });
      return outboxEnvelopeSchema.parse(row.payload).payload;
    };

    expect(
      userRegisteredPayloadSchema.parse(await payloadOf(DOMAIN_EVENTS.USERS_REGISTERED)),
    ).toEqual({ email: 'contract@test.com' });
    expect(userLoggedInPayloadSchema.parse(await payloadOf(DOMAIN_EVENTS.USERS_LOGGED_IN))).toEqual(
      { sessionId: session.id, ip: '203.0.113.5' },
    );
    expect(
      userLoggedOutPayloadSchema.parse(await payloadOf(DOMAIN_EVENTS.USERS_LOGGED_OUT)),
    ).toMatchObject({ tokenId: session.id, ip: '203.0.113.5' });
  });

  it('returns null for unknown id', async () => {
    // A syntactically valid UUID with no row exercises the not-found branch
    // without tripping the Postgres type check.
    const result = await repository.findById('00000000-0000-0000-0000-000000000000');
    expect(result).toBeNull();
  });
}, 90_000);
