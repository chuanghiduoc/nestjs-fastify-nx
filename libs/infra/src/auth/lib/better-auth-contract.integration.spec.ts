import { afterAll, beforeAll, expect, it } from 'vitest';
import { betterAuth } from 'better-auth';
import { createMigratedTestDatabase } from '@nestjs-fastify-nx/testing';
import { type AuthTestDatabase, startAuthTestDatabase } from '../testing/auth-test-database';
import { createAuthTestInstance, type AuthTestInstance } from '../testing/auth-test-instance';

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

const ACCEPTED_DIFFERENCES = [
  'User.twoFactorEnabled: must be `Boolean?`, because Better Auth can write null to it',
  'Session.activeOrganizationId: must be `String?` (found pg/uuid@1)',
  'Session.activeTeamId: must be `String?` (found pg/uuid@1)',
  'TwoFactor.verified: must be `Boolean?`, because Better Auth can write null to it',
  'TwoFactor.failedVerificationCount: must be `Int?`, because Better Auth can write null to it',
  'Invitation.teamId: must be `String?` (found pg/uuid@1)',
];

it('has each field that Better Auth writes, and differs only in uuid references and in stricter two-factor columns', async () => {
  const { options } = instance.auth;
  const checked = betterAuth({
    ...options,
    advanced: { ...options.advanced, database: { generateId: 'uuid', validateSchema: true } },
  });

  const failure = await checked.api.getSession({ headers: new Headers() }).then(
    () => new Error(''),
    (error: Error) => error,
  );

  const differences = failure.message.split('\n').filter((line) => /^ {2}\w+\.\w+: /.test(line));
  expect(differences.map((line) => line.trim())).toEqual(ACCEPTED_DIFFERENCES);
});
