import type { UserRepositoryPort } from '../domain/ports/user-repository.port';
import type { User } from '../domain/entities/user.entity';

export class MockUserRepository implements UserRepositoryPort {
  private readonly store = new Map<string, User>();

  findById(id: string): Promise<User | null> {
    return Promise.resolve(this.store.get(id) ?? null);
  }

  add(user: User): void {
    this.store.set(user.id, user);
  }
}
