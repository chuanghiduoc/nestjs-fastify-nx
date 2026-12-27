import type { prismaAdapter } from '@prisma/orm-better-auth';
import type { DatabaseQueries } from '@nestjs-fastify-nx/infra/database';

type AdapterFactory = ReturnType<typeof prismaAdapter>;
type Adapter = ReturnType<AdapterFactory>;
type FindOneQuery = Parameters<Adapter['findOne']>[0];

function lookedUpToken({ model, where, join, select }: FindOneQuery): string | undefined {
  if (model !== 'session' || join?.['user'] !== true || select || where.length !== 1) {
    return undefined;
  }
  const [{ field, value, operator = 'eq' }] = where;
  return field === 'token' && operator === 'eq' && typeof value === 'string' ? value : undefined;
}

function sessionWithUserQuery(client: DatabaseQueries, token: string) {
  const { id, expiresAt, createdAt, updatedAt, ipAddress, userAgent, ...session } =
    client.sql.public.sessions.columns;
  const { name, email, emailVerified, image, role, status, twoFactorEnabled, ...user } =
    client.sql.public.users.columns;
  return client.raw.sql`
    SELECT s.id, s."expiresAt", s.token, s."createdAt", s."updatedAt", s."ipAddress", s."userAgent",
           s."userId", s."activeOrganizationId", s."activeTeamId",
           u.name, u.email, u."emailVerified", u.image, u.role, u.status, u."twoFactorEnabled",
           u."createdAt" AS "userCreatedAt", u."updatedAt" AS "userUpdatedAt"
      FROM "sessions" s
      JOIN "users" u ON u.id = s."userId"
     WHERE s.token = ${token}`
    .returnsRow({
      ...{ id, expiresAt, createdAt, updatedAt, ipAddress, userAgent },
      token: session.token,
      userId: session.userId,
      activeOrganizationId: session.activeOrganizationId,
      activeTeamId: session.activeTeamId,
      ...{ name, email, emailVerified, image, role, status, twoFactorEnabled },
      userCreatedAt: user.createdAt,
      userUpdatedAt: user.updatedAt,
    })
    .build();
}

async function readSessionWithUser(client: DatabaseQueries, token: string) {
  const [row] = await client.query(sessionWithUserQuery(client, token));
  if (!row) return null;
  const { name, email, emailVerified, image, role, status, twoFactorEnabled, ...rest } = row;
  const { userCreatedAt: createdAt, userUpdatedAt: updatedAt, ...session } = rest;
  const profile = { name, email, emailVerified, image, role, status, twoFactorEnabled };
  return { ...session, user: { id: session.userId, ...profile, createdAt, updatedAt } };
}

export function readSessionInOneQuery(
  createAdapter: AdapterFactory,
  client: DatabaseQueries,
): AdapterFactory {
  return (options) => {
    const adapter = createAdapter(options);
    const findOne: Adapter['findOne'] = adapter.findOne.bind(adapter);
    adapter.findOne = async <T>(query: FindOneQuery) => {
      const token = lookedUpToken(query);
      if (token === undefined) return findOne<T>(query);
      return (await readSessionWithUser(client, token)) as T | null;
    };
    return adapter;
  };
}
