import type { UserRepositoryPort } from '../domain/ports/user-repository.port';
import type { User } from '../domain/entities/user.entity';

export class MockUserRepository implements UserRepositoryPort {
  private readonly store = new Map<string, User>();

  findById(id: string): Promise<User | null> {
    return Promise.resolve(this.store.get(id) ?? null);
  }

  findByEmail(email: string): Promise<User | null> {
    return Promise.resolve(
      [...this.store.values()].find((u) => u.email.toString() === email) ?? null,
    );
  }

  save(user: User): Promise<void> {
    this.store.set(user.id, user);
    return Promise.resolve();
  }

  clear(): void {
    this.store.clear();
  }
}
