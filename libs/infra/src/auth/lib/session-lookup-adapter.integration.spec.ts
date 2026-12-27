import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMigratedTestDatabase } from '@nestjs-fastify-nx/testing';
import { type AuthTestDatabase, startAuthTestDatabase } from '../testing/auth-test-database';
import { createAuthTestInstance, type AuthTestInstance } from '../testing/auth-test-instance';

interface StoredSession {
  readonly token: string;
  readonly userId: string;
}

describe('Session lookup in one query (integration)', () => {
  let database: AuthTestDatabase;
  let instance: AuthTestInstance;

  beforeAll(async () => {
    database = await startAuthTestDatabase(await createMigratedTestDatabase());
    const home = await database.prisma.db.orm.public.Organization.create({
      name: 'Home',
      slug: 'home',
    });
    instance = await createAuthTestInstance(database.prisma.db, home, {
      send: () => Promise.resolve(),
    });
  });

  afterAll(() => database?.close());

  async function storedSession(email: string): Promise<StoredSession> {
    await instance.signUp(email);
    const session = await database.prisma.db.orm.public.Session.where((row) =>
      row.user.some({ email }),
    )
      .select('token', 'userId')
      .first();
    if (!session) throw new Error(`No session for ${email}`);
    return session;
  }

  it('returns each field that the query of Better Auth returns', async () => {
    const { token, userId } = await storedSession('fields@example.test');
    const { adapter } = await instance.auth.$context;
    const byToken = { field: 'token', value: token };

    const inOneQuery = await adapter.findOne({
      model: 'session',
      where: [byToken],
      join: { user: true },
    });
    const byBetterAuth = await adapter.findOne({
      model: 'session',
      where: [byToken, { field: 'userId', value: userId }],
      join: { user: true },
    });

    expect(byBetterAuth).toMatchObject({ token, user: { id: userId } });
    expect(inOneQuery).toEqual(byBetterAuth);
  });

  it('finds nothing for a token that no session has', async () => {
    const { adapter } = await instance.auth.$context;

    await expect(
      adapter.findOne({
        model: 'session',
        where: [{ field: 'token', value: 'unknown' }],
        join: { user: true },
      }),
    ).resolves.toBeNull();
  });
});
