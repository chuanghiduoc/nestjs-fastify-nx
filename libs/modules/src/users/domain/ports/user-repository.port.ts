import type { User } from '../entities/user.entity';

export const USER_REPOSITORY_PORT = Symbol('USER_REPOSITORY_PORT');

export interface UserRepositoryPort {
  findById(id: string): Promise<User | null>;
  lock(ids: readonly string[]): Promise<void>;
  ban(id: string): Promise<boolean>;
  unban(id: string): Promise<boolean>;
}
