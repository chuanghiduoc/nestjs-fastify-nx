import { describe, it, expect, beforeEach, vi } from 'vitest';
import { DomainException } from '@nestjs-fastify-nx/core';
import type { QueryBus } from '@nestjs/cqrs';
import { UserResolver } from './user.resolver';
import type { AuthenticatedSession } from '@nestjs-fastify-nx/infra/auth';

const mockSession: AuthenticatedSession = {
  userId: 'u1',
  email: 'test@example.com',
  emailVerified: true,
  name: 'Test User',
  role: 'USER',
  status: 'ACTIVE',
  sessionId: 's1',
};

describe('UserResolver', () => {
  let resolver: UserResolver;
  let execute: ReturnType<typeof vi.fn>;
  let queryBus: QueryBus;

  beforeEach(() => {
    execute = vi.fn();
    queryBus = { execute } as unknown as QueryBus;
    resolver = new UserResolver(queryBus);
  });

  describe('me', () => {
    it('returns null when the account was deleted (not_found DomainException)', async () => {
      execute.mockRejectedValueOnce(
        new DomainException({
          kind: 'not_found',
          code: 'user_not_found',
          violations: [],
        }),
      );
      const result = await resolver.me(mockSession);
      expect(result).toBeNull();
    });

    it('rethrows non-404 errors from the query bus', async () => {
      execute.mockRejectedValueOnce(new Error('db down'));
      await expect(resolver.me(mockSession)).rejects.toThrow('db down');
    });
  });
});
