import { randomUUID } from 'node:crypto';
import { afterEach, beforeAll, afterAll, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@nestjs-fastify-nx/infra/database';
import { createMigratedTestDatabase } from '@nestjs-fastify-nx/testing';
import { type AuthTestDatabase, startAuthTestDatabase } from '../testing/auth-test-database';
import {
  AUTH_TEST_PASSWORD,
  authTestHeaders,
  createAuthTestInstance,
  type AuthTestInstance,
  type SignedInAccount,
} from '../testing/auth-test-instance';

interface SessionReadFault {
  interrupted: number;
}

function withInterruptibleSessionReads(db: PrismaClient, fault: SessionReadFault): PrismaClient {
  const sessions = new Proxy(db.session, {
    get(delegate, property) {
      if (property !== 'findFirst') return Reflect.get(delegate, property, delegate);
      const findFirst = delegate.findFirst.bind(delegate);
      return ((...args: Parameters<typeof delegate.findFirst>) => {
        if (fault.interrupted > 0) {
          fault.interrupted -= 1;
          return Promise.reject(new Error('Session read interrupted'));
        }
        return findFirst(...args);
      }) as typeof delegate.findFirst;
    },
  });
  return new Proxy(db, {
    get: (target, property) =>
      property === 'session' ? sessions : target[property as keyof PrismaClient],
  }) as PrismaClient;
}

describe('Policy checks when the first session read of a request fails (integration)', () => {
  let database: AuthTestDatabase;
  let instance: AuthTestInstance;
  const fault: SessionReadFault = { interrupted: 0 };

  beforeAll(async () => {
    database = await startAuthTestDatabase(await createMigratedTestDatabase());
    const home = await database.prisma.db.organization.create({
      data: { name: 'Home', slug: 'home' },
    });
    instance = await createAuthTestInstance(
      withInterruptibleSessionReads(database.prisma.db, fault),
      home,
      { send: () => Promise.resolve() },
    );
  });

  afterAll(async () => {
    await database?.close();
  });

  afterEach(() => {
    fault.interrupted = 0;
  });

  function requestEmailChange(account: SignedInAccount): Promise<unknown> {
    return instance.auth.api.changeEmail({
      body: { newEmail: `${randomUUID()}@example.test` },
      headers: authTestHeaders(undefined, account.cookie),
    });
  }

  function signedInAs(account: SignedInAccount): Promise<unknown> {
    return instance.auth.api.getSession({ headers: authTestHeaders(undefined, account.cookie) });
  }

  it('refuses the change of an unverified email address while the database answers', async () => {
    const account = await instance.signUp('unverified@example.test');

    await expect(requestEmailChange(account)).rejects.toMatchObject({ statusCode: 403 });
  });

  it('still refuses the change when the first session read of the request fails', async () => {
    const account = await instance.signUp('first-read-fails@example.test');
    fault.interrupted = 1;

    await expect(requestEmailChange(account)).rejects.toMatchObject({ statusCode: 403 });
  });

  it('adds no session read for a request that carries no session cookie', async () => {
    fault.interrupted = 1;

    await expect(
      instance.auth.api.signInEmail({
        body: { email: 'stranger@example.test', password: AUTH_TEST_PASSWORD },
        headers: authTestHeaders(),
      }),
    ).rejects.toMatchObject({ statusCode: 401 });
    expect(fault.interrupted).toBe(1);
  });

  it('answers 503 when its session cannot be read, instead of skipping the checks', async () => {
    const account = await instance.signUp('unreadable-session@example.test');
    fault.interrupted = 2;

    await expect(requestEmailChange(account)).rejects.toMatchObject({ statusCode: 503 });
  });

  it('does not report a sign-out as done while the session cannot be read', async () => {
    const account = await instance.signUp('sign-out@example.test');
    fault.interrupted = 2;

    await expect(
      instance.auth.api.signOut({ headers: authTestHeaders(undefined, account.cookie) }),
    ).rejects.toMatchObject({ statusCode: 503 });

    expect(await signedInAs(account)).toMatchObject({ user: { id: account.userId } });
  });

  it('signs out while the database answers', async () => {
    const account = await instance.signUp('signed-out@example.test');

    await instance.auth.api.signOut({ headers: authTestHeaders(undefined, account.cookie) });

    expect(await signedInAs(account)).toBeNull();
  });
});
