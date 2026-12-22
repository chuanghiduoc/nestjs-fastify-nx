import { beforeEach, describe, expect, it } from 'vitest';
import { SYSTEM_ROLES, USER_STATUS, decodeCursor, generateId } from '@nestjs-fastify-nx/shared';
import { InMemoryMemberRepository } from '../../testing/in-memory-repositories';
import type { MemberRecord } from '../../domain/ports/member-repository.port';
import { ListMembersHandler, ListMembersQuery } from './list-members';

const ORG_ID = '019dd1a5-9235-70db-8d57-54ef90300001';

describe('ListMembersHandler', () => {
  let members: InMemoryMemberRepository;
  let handler: ListMembersHandler;

  function seedMember(email: string): MemberRecord {
    const createdAt = new Date();
    const member: MemberRecord = {
      id: generateId(),
      email,
      name: email,
      role: SYSTEM_ROLES.MEMBER,
      status: USER_STATUS.ACTIVE,
      createdAt,
      updatedAt: createdAt,
      membership: { id: generateId(), createdAt },
    };
    members.seed(ORG_ID, member);
    return member;
  }

  beforeEach(() => {
    members = new InMemoryMemberRepository();
    handler = new ListMembersHandler(members);
  });

  it('resumes after the membership of the last item, not after its account', async () => {
    const [oldest] = ['u0', 'u1', 'u2'].map((name) => seedMember(`${name}@test.com`));

    const result = await handler.execute(new ListMembersQuery(ORG_ID, 10));

    expect(decodeCursor(result.lastCursor ?? '')).toEqual(oldest.membership);
  });

  it('rejects an invalid startingAfter cursor instead of returning the first page', async () => {
    seedMember('x@test.com');

    await expect(
      handler.execute(new ListMembersQuery(ORG_ID, 10, { startingAfter: '!!!invalid!!!' })),
    ).rejects.toMatchObject({ kind: 'malformed', code: 'invalid_cursor', permanent: true });
  });
});
