import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { QueryBus } from '@nestjs/cqrs';
import {
  ListMembersFilterDto,
  ListMembersQuery,
  type MemberListItemDto,
} from '@nestjs-fastify-nx/modules/organizations';
import { SYSTEM_ROLES, USER_STATUS } from '@nestjs-fastify-nx/shared';
import { AdminUsersController } from './admin-users.controller';

const SESSION = {
  userId: '019dd1a5-9235-70db-8d57-54ef90300003',
  email: 'admin@example.com',
  name: 'Admin',
  role: 'USER',
  status: 'ACTIVE',
  sessionId: 's-1',
  organizationId: '019dd1a5-9235-70db-8d57-54ef90300001',
} as const;

function createUserListItem(overrides: Partial<MemberListItemDto> = {}): MemberListItemDto {
  return {
    id: '019dd1a5-9235-70db-8d57-54ef901d8185',
    email: 'user@test.com',
    name: 'Test User',
    role: SYSTEM_ROLES.MEMBER,
    status: USER_STATUS.ACTIVE,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    ...overrides,
  };
}

describe('AdminUsersController', () => {
  let queryBus: { execute: ReturnType<typeof vi.fn> };
  let controller: AdminUsersController;

  beforeEach(() => {
    queryBus = { execute: vi.fn() };
    controller = new AdminUsersController(queryBus as unknown as QueryBus);
  });

  it('dispatches a ListMembersQuery built from the filter DTO', async () => {
    queryBus.execute.mockResolvedValue({ data: [], hasMore: false, lastCursor: null });
    const filter: ListMembersFilterDto = Object.assign(new ListMembersFilterDto(), {
      limit: 25,
      startingAfter: 'cursor-abc',
      role: SYSTEM_ROLES.ADMIN,
      status: USER_STATUS.ACTIVE,
      search: 'jane',
    });

    await controller.list(SESSION, filter);

    expect(queryBus.execute).toHaveBeenCalledTimes(1);
    const dispatched = queryBus.execute.mock.calls[0][0] as ListMembersQuery;
    expect(dispatched).toBeInstanceOf(ListMembersQuery);
    expect(dispatched).toMatchObject({
      limit: 25,
      startingAfter: 'cursor-abc',
      role: SYSTEM_ROLES.ADMIN,
      status: USER_STATUS.ACTIVE,
      search: 'jane',
    });
  });

  it('maps the query result into the Stripe-style cursor envelope scoped to the admin/users URL', async () => {
    const items = [
      createUserListItem(),
      createUserListItem({ id: 'second-id', email: 'b@test.com' }),
    ];
    queryBus.execute.mockResolvedValue({ data: items, hasMore: true, lastCursor: 'next-cursor' });
    const filter: ListMembersFilterDto = Object.assign(new ListMembersFilterDto(), {
      limit: 10,
    });

    const result = await controller.list(SESSION, filter);

    expect(result).toMatchObject({
      object: 'list',
      url: '/api/v1/admin/users',
      data: items,
      hasMore: true,
      lastCursor: 'next-cursor',
    });
  });

  it('returns an empty envelope with a null cursor when the query yields no rows', async () => {
    queryBus.execute.mockResolvedValue({ data: [], hasMore: false, lastCursor: null });
    const filter: ListMembersFilterDto = Object.assign(new ListMembersFilterDto(), {
      limit: 10,
    });

    const result = await controller.list(SESSION, filter);

    expect(result.data).toEqual([]);
    expect(result.hasMore).toBe(false);
    expect(result.lastCursor).toBeNull();
  });
});
