import { all } from '@prisma/orm-postgres/orm-client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { I18nService } from 'nestjs-i18n';
import type { Socket } from 'socket.io';
import type { OrganizationPolicy } from '@nestjs-fastify-nx/infra/auth';
import { createBetterAuth, type BetterAuthInstance } from '@nestjs-fastify-nx/infra/auth/testing';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import { createMigratedTestDatabase, type TestDatabase } from '@nestjs-fastify-nx/testing';
import { isSessionRefusal, revalidateWsSession } from './ws-auth.adapter';

describe('WebSocket session read (integration)', () => {
  let database: TestDatabase;
  let prisma: PrismaService;
  let auth: BetterAuthInstance;
  let socket: Socket;

  async function signUp(): Promise<string> {
    const { headers } = await auth.api.signUpEmail({
      body: { email: 'ada@sockets.test', password: 'correct-horse-battery-staple', name: 'Ada' },
      returnHeaders: true,
    });
    return headers
      .getSetCookie()
      .map((entry) => entry.split(';')[0])
      .join('; ');
  }

  async function createOrganization(userId: string): Promise<string> {
    const { id } = await prisma.db.orm.public.Organization.create({
      name: 'Personal',
      slug: `personal-${userId}`,
    });
    return id;
  }

  beforeEach(async () => {
    database = await createMigratedTestDatabase();
    process.env['DATABASE_URL'] = database.url;
    prisma = new PrismaService();
    await prisma.onModuleInit();
    auth = createBetterAuth(prisma.db, { send: () => Promise.resolve() }, {} as I18nService, {
      session: { resolveOrganizationId: createOrganization },
      organization: () => ({}) as OrganizationPolicy,
    });
    const cookie = await signUp();
    socket = { handshake: { headers: { cookie }, auth: {} }, data: {} } as unknown as Socket;
    await revalidateWsSession(auth, socket);
  });

  afterEach(async () => {
    await prisma?.onApplicationShutdown();
    await database?.drop();
  });

  async function readFailure(): Promise<unknown> {
    return revalidateWsSession(auth, socket).then(
      () => undefined,
      (error: unknown) => error,
    );
  }

  it('reports a revoked session as a refusal', async () => {
    await prisma.db.orm.public.Session.where(all()).deleteAndCount();

    expect(isSessionRefusal(await readFailure())).toBe(true);
  });

  it('does not report a lost database as a refusal', async () => {
    await database.drop();

    const failure = await readFailure();

    expect(failure).toBeInstanceOf(Error);
    expect(isSessionRefusal(failure)).toBe(false);
  });
});
