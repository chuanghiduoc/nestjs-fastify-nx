import { describe, expect, it, vi } from 'vitest';
import type { PrismaClient, TransactionClient } from '@nestjs-fastify-nx/infra/database';
import { authMutation, createAuthMutationTransactions } from './auth-mutation-transaction';

const base = 'https://api.example.test/api/auth';

describe('authMutation', () => {
  it('includes invitation confirmation and the account deletion callback', async () => {
    await expect(
      authMutation(new Request(base + '/organization/accept-invitation', { method: 'POST' })),
    ).resolves.toBe('invitation');
    await expect(
      authMutation(new Request(base + '/delete-user/callback?token=fixture')),
    ).resolves.toBe('deletion');
  });

  it('does not hold a database transaction during the deletion email request', async () => {
    const request = new Request(base + '/delete-user', { method: 'POST', body: '{}' });
    await expect(authMutation(request)).resolves.toBeUndefined();
    await expect(request.json()).resolves.toEqual({});
  });

  it('includes token confirmation without consuming the original request', async () => {
    const body = { token: 'fixture' };
    const request = new Request(base + '/delete-user', {
      method: 'POST',
      body: JSON.stringify(body),
    });
    await expect(authMutation(request)).resolves.toBe('deletion');
    await expect(request.json()).resolves.toEqual(body);
  });
});

function transactionHarness() {
  const primary = vi.fn().mockResolvedValue({ count: 1 });
  const scoped = vi.fn().mockResolvedValue({ count: 1 });
  const commits = vi.fn();
  const rollbacks = vi.fn();
  const transaction = vi.fn(async (run: (tx: TransactionClient) => Promise<unknown>) => {
    const tx = { member: { deleteMany: scoped } } as unknown as TransactionClient;
    try {
      const result = await run(tx);
      commits();
      return result;
    } catch (err) {
      rollbacks();
      throw err;
    }
  });
  const prisma = {
    member: { deleteMany: primary },
    $transaction: transaction,
  } as unknown as PrismaClient;
  return { ...createAuthMutationTransactions(prisma), primary, scoped, commits, rollbacks };
}

describe('createAuthMutationTransactions', () => {
  it('uses the scoped client for writes and only commits on success', async () => {
    const scope = transactionHarness();
    const response = await scope.run(async () => {
      await scope.client.member.deleteMany({ where: { userId: 'fixture' } });
      return new Response(null, { status: 204 });
    });

    expect(response.status).toBe(204);
    expect(scope.scoped).toHaveBeenCalledOnce();
    expect(scope.primary).not.toHaveBeenCalled();
    expect(scope.commits).toHaveBeenCalledOnce();
    expect(scope.rollbacks).not.toHaveBeenCalled();
    await scope.client.member.deleteMany({ where: { userId: 'outside' } });
    expect(scope.primary).toHaveBeenCalledOnce();
  });

  it('rolls back on a thrown operation error', async () => {
    const scope = transactionHarness();
    await expect(
      scope.run(async () => {
        await scope.client.member.deleteMany({ where: { userId: 'fixture' } });
        throw new Error('Cannot finish transaction');
      }),
    ).rejects.toThrow('Cannot finish transaction');

    expect(scope.scoped).toHaveBeenCalledOnce();
    expect(scope.rollbacks).toHaveBeenCalledOnce();
    expect(scope.commits).not.toHaveBeenCalled();
  });

  it('returns an unsuccessful response without staged cookies and rolls back', async () => {
    const scope = transactionHarness();
    const response = await scope.run(async () => {
      await scope.client.member.deleteMany({ where: { userId: 'fixture' } });
      return Response.json(
        { code: 'FIXTURE_FAILURE' },
        { status: 409, headers: { 'set-cookie': 'fixture=pending' } },
      );
    });

    expect(response.status).toBe(409);
    expect(response.headers.has('set-cookie')).toBe(false);
    await expect(response.json()).resolves.toEqual({ code: 'FIXTURE_FAILURE' });
    expect(scope.rollbacks).toHaveBeenCalledOnce();
    expect(scope.commits).not.toHaveBeenCalled();
  });

  it('preserves a protocol failure which intentionally commits', async () => {
    const scope = transactionHarness();
    const response = await scope.run(
      () => Promise.resolve(Response.json({ code: 'INVALID_TOKEN' }, { status: 404 })),
      () => Promise.resolve(true),
    );

    expect(response.status).toBe(404);
    expect(scope.commits).toHaveBeenCalledOnce();
    expect(scope.rollbacks).not.toHaveBeenCalled();
  });
});
