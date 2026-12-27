import { randomUUID } from 'node:crypto';
import { afterEach, beforeAll, afterAll, describe, expect, it, vi } from 'vitest';
import { Client } from 'pg';
import { createMigratedTestDatabase } from '@nestjs-fastify-nx/testing';
import { type AuthTestDatabase, startAuthTestDatabase } from '../testing/auth-test-database';
import {
  AUTH_TEST_PASSWORD,
  authTestHeaders,
  createAuthTestInstance,
  type AuthTestInstance,
  type SignedInAccount,
} from '../testing/auth-test-instance';

const SESSION_READ = /^\s*(WITH|SELECT)\b[\s\S]*"sessions"/i;

interface SessionReadFault {
  interrupted: number;
}

function interruptSessionReads(fault: SessionReadFault): void {
  const send = Client.prototype.query as (this: Client, ...args: unknown[]) => unknown;
  vi.spyOn(Client.prototype, 'query').mockImplementation(function (
    this: Client,
    ...args: unknown[]
  ) {
    const [statement] = args;
    const text = typeof statement === 'string' ? statement : (statement as { text: string }).text;
    if (fault.interrupted > 0 && SESSION_READ.test(text)) {
      fault.interrupted -= 1;
      throw new Error('Session read interrupted');
    }
    return send.apply(this, args);
  } as never);
}

describe('Policy checks when the first session read of a request fails (integration)', () => {
  let database: AuthTestDatabase;
  let instance: AuthTestInstance;
  const fault: SessionReadFault = { interrupted: 0 };

  beforeAll(async () => {
    database = await startAuthTestDatabase(await createMigratedTestDatabase());
    const home = await database.prisma.db.orm.public.Organization.create({
      name: 'Home',
      slug: 'home',
    });
    interruptSessionReads(fault);
    instance = await createAuthTestInstance(database.prisma.db, home, {
      send: () => Promise.resolve(),
    });
  });

  afterAll(async () => {
    vi.restoreAllMocks();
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
