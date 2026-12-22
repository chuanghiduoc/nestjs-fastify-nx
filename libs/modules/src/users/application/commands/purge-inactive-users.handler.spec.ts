import { describe, expect, it, vi } from 'vitest';
import type { InactiveUserRepositoryPort } from '../../domain/ports/inactive-user-repository.port';
import { PurgeInactiveUsersHandler } from './purge-inactive-users';

function setup(ids: string[]) {
  const users = {
    findInactiveIds: vi
      .fn<InactiveUserRepositoryPort['findInactiveIds']>()
      .mockResolvedValueOnce(ids)
      .mockResolvedValue([]),
    deleteInactive: vi.fn<InactiveUserRepositoryPort['deleteInactive']>(),
  };
  return { users, handler: new PurgeInactiveUsersHandler(users) };
}

describe('PurgeInactiveUsersHandler', () => {
  it('deletes the rest of a refused batch one by one', async () => {
    const { users, handler } = setup(['sole-owner', 'plain']);
    users.deleteInactive.mockImplementation((ids) =>
      Promise.resolve(
        ids.includes('sole-owner')
          ? { outcome: 'refused' }
          : { outcome: 'deleted', count: ids.length },
      ),
    );

    await expect(handler.execute()).resolves.toEqual({ purged: 1, retained: 1 });

    expect(users.deleteInactive.mock.calls.map(([ids]) => ids)).toEqual([
      ['sole-owner', 'plain'],
      ['sole-owner'],
      ['plain'],
    ]);
  });

  it('stops the run on any other failure', async () => {
    const failure = new Error('connection lost');
    const { users, handler } = setup(['one', 'two']);
    users.deleteInactive.mockRejectedValue(failure);

    await expect(handler.execute()).rejects.toBe(failure);

    expect(users.deleteInactive).toHaveBeenCalledOnce();
  });
});
