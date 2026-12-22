import { beforeEach, describe, expect, it } from 'vitest';
import { SYSTEM_ROLES, USER_STATUS, decodeCursor, generateId } from '@nestjs-fastify-nx/shared';
import { InMemoryMemberRepository } from '../../testing/in-memory-repositories';
import { ListMembersHandler, ListMembersQuery } from './list-members';

const ORG_ID = '019dd1a5-9235-70db-8d57-54ef90300001';

describe('ListMembersHandler', () => {
  let members: InMemoryMemberRepository;
  let handler: ListMembersHandler;

  function seedMember(email: string): void {
    const createdAt = new Date();
    members.seed(ORG_ID, {
      id: generateId(),
      email,
      name: email,
      role: SYSTEM_ROLES.MEMBER,
      status: USER_STATUS.ACTIVE,
      createdAt,
      updatedAt: createdAt,
    });
  }

  beforeEach(() => {
    members = new InMemoryMemberRepository();
    handler = new ListMembersHandler(members);
  });

  it('lastCursor decodes to createdAt + id of last item in data', async () => {
    for (let i = 0; i < 3; i++) seedMember(`u${i}@test.com`);

    const result = await handler.execute(new ListMembersQuery(ORG_ID, 10));
    const last = result.data[result.data.length - 1];
    const decoded = decodeCursor(result.lastCursor ?? '');

    expect(decoded).toEqual({ createdAt: last.createdAt, id: last.id });
  });

  it('rejects an invalid startingAfter cursor instead of returning the first page', async () => {
    seedMember('x@test.com');

    await expect(
      handler.execute(new ListMembersQuery(ORG_ID, 10, { startingAfter: '!!!invalid!!!' })),
    ).rejects.toMatchObject({ kind: 'malformed', code: 'invalid_cursor', permanent: true });
  });
});
