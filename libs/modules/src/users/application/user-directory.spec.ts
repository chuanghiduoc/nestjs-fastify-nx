import { describe, expect, it } from 'vitest';
import { generateId } from '@nestjs-fastify-nx/shared';
import { MockUserRepository } from '../testing/mock-user-repository';
import { UserFactory } from '../testing/user.factory';
import { UserDirectory } from './user-directory';

describe('UserDirectory', () => {
  it('returns only the name and the email of a user', async () => {
    const users = new MockUserRepository();
    const user = UserFactory.create({ name: 'Ada', email: 'ada@test.com' });
    await users.save(user);

    await expect(new UserDirectory(users).getIdentity(user.id)).resolves.toEqual({
      name: 'Ada',
      email: 'ada@test.com',
    });
  });

  it('refuses an unknown user', async () => {
    await expect(
      new UserDirectory(new MockUserRepository()).getIdentity(generateId()),
    ).rejects.toMatchObject({ kind: 'not_found', code: 'user_not_found' });
  });
});
