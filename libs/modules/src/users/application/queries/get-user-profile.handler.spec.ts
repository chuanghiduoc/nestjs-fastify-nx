import { describe, it, expect, beforeEach } from 'vitest';
import { DomainException } from '@nestjs-fastify-nx/core';
import { GetUserProfileHandler } from './get-user-profile';
import { GetUserProfileQuery } from './get-user-profile';
import { MockUserRepository } from '../../testing/mock-user-repository';
import { UserFactory } from '../../testing/user.factory';

describe('GetUserProfileHandler', () => {
  let handler: GetUserProfileHandler;
  let userRepo: MockUserRepository;

  beforeEach(() => {
    userRepo = new MockUserRepository();
    handler = new GetUserProfileHandler(userRepo);
  });

  it('returns a UserProfileResult for an existing user', async () => {
    const user = UserFactory.create({ email: 'profile@example.com' });
    await userRepo.save(user);

    const result = await handler.execute(new GetUserProfileQuery(user.id));

    expect(result.id).toBe(user.id);
    expect(result.email).toBe(user.email.toString());
    expect(result.role).toBe(user.role);
    expect(result.createdAt).toBeInstanceOf(Date);
  });

  it('throws DomainException when the user does not exist', async () => {
    await expect(handler.execute(new GetUserProfileQuery('non-existent-id'))).rejects.toThrow(
      DomainException,
    );
  });

  it('does not expose the password hash in the DTO', async () => {
    const user = UserFactory.create({ email: 'nohash@example.com' });
    await userRepo.save(user);

    const result = await handler.execute(new GetUserProfileQuery(user.id));

    expect(result).not.toHaveProperty('passwordHash');
    expect(Object.keys(result).sort()).toEqual([
      'createdAt',
      'email',
      'id',
      'name',
      'role',
      'status',
      'updatedAt',
    ]);
  });
});
