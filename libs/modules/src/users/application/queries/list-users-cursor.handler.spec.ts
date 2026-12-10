import { describe, it, expect, beforeEach } from 'vitest';
import { decodeCursor, generateId } from '@nestjs-fastify-nx/shared';
import { MockUserRepository } from '../../testing/mock-user-repository';
import { UserFactory } from '../../testing/user.factory';
import { ListUsersCursorHandler } from './list-users-cursor';
import { ListUsersCursorQuery } from './list-users-cursor';
import type { User } from '../../domain/entities/user.entity';

const ORG_ID = '019dd1a5-9235-70db-8d57-54ef90300001';

describe('ListUsersCursorHandler', () => {
  let repo: MockUserRepository;
  let handler: ListUsersCursorHandler;

  async function seedMember(
    overrides: Partial<{ email: string; name: string }> = {},
    organizationId = ORG_ID,
    role = 'member',
  ): Promise<User> {
    const user = UserFactory.create(overrides);
    await repo.save(user);
    repo.addMembership(user.id, organizationId, role);
    return user;
  }

  beforeEach(() => {
    repo = new MockUserRepository();
    // Inject repo directly (bypasses NestJS DI in unit tests)
    handler = new ListUsersCursorHandler(repo as never);
    UserFactory.reset();
    repo.clear();
  });

  it('never leaks the platform role when the membership role is missing', async () => {
    const createdAt = new Date('2026-01-01T00:00:00.000Z');
    const item = {
      id: generateId(),
      email: 'no-membership@test.com',
      name: 'No Membership',
      role: 'ADMIN',
      organizationRole: undefined,
      status: 'ACTIVE',
      createdAt,
      updatedAt: createdAt,
    };
    const port = {
      findAllCursor: () => Promise.resolve({ items: [item], hasMore: false }),
    } as never;
    const stubHandler = new ListUsersCursorHandler(port);

    const result = await stubHandler.execute(new ListUsersCursorQuery(ORG_ID, 10));

    expect(result.data).toHaveLength(1);
    expect(result.data[0]?.role).toBe('');
  });

  it('lastCursor decodes to createdAt + id of last item in data', async () => {
    for (let i = 0; i < 3; i++) {
      await seedMember({ email: `u${i}@test.com` });
    }

    const result = await handler.execute(new ListUsersCursorQuery(ORG_ID, 10));
    const last = result.data[result.data.length - 1];
    const decoded = decodeCursor(result.lastCursor ?? '');

    expect(decoded).not.toBeNull();
    if (!decoded) throw new Error('cursor must decode');
    expect(decoded.id).toBe(last.id);
    expect(decoded.createdAt.toISOString()).toBe(new Date(last.createdAt).toISOString());
  });

  it('rejects an invalid startingAfter cursor instead of returning the first page', async () => {
    await seedMember({ email: 'x@test.com' });

    // Asserted on the domain kind, not an HTTP status: this layer runs under REST, GraphQL and the
    // scheduler, and only the transport knows that `malformed` means 400.
    await expect(
      handler.execute(new ListUsersCursorQuery(ORG_ID, 10, { startingAfter: '!!!invalid!!!' })),
    ).rejects.toMatchObject({ kind: 'malformed', code: 'invalid_cursor', permanent: true });
  });
});
