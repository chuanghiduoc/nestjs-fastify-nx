import { Inject, Injectable } from '@nestjs/common';
import type { UserDirectoryPort, UserIdentity } from '../contract';
import {
  USER_REPOSITORY_PORT,
  type UserRepositoryPort,
} from '../domain/ports/user-repository.port';
import { userNotFound } from './user-errors';

@Injectable()
export class UserDirectory implements UserDirectoryPort {
  constructor(@Inject(USER_REPOSITORY_PORT) private readonly users: UserRepositoryPort) {}

  async getIdentity(userId: string): Promise<UserIdentity> {
    const user = await this.users.findById(userId);
    if (!user) throw userNotFound();
    return { name: user.name, email: user.email.toString() };
  }
}
