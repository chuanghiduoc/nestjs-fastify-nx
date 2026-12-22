import { paginateNewestFirst } from '@nestjs-fastify-nx/shared';
import type {
  FindSessionsCursorOptions,
  FindSessionsCursorResult,
  SessionRecord,
  SessionRepositoryPort,
} from './session-repository.port';

const MS_PER_DAY = 86_400_000;

export class InMemorySessionRepository implements SessionRepositoryPort {
  private readonly sessions = new Map<string, SessionRecord>();

  seed(session: SessionRecord): void {
    this.sessions.set(session.id, session);
  }

  findAllCursor(options: FindSessionsCursorOptions): Promise<FindSessionsCursorResult> {
    const matching = [...this.sessions.values()]
      .filter((session) => session.userId === options.userId)
      .filter((session) =>
        options.activeOnly ? session.expiresAt.getTime() > options.now.getTime() : true,
      );

    return Promise.resolve(
      paginateNewestFirst(matching, { startingAfter: options.startingAfter, limit: options.limit }),
    );
  }

  deleteForUser(userId: string, id: string): Promise<boolean> {
    const session = this.sessions.get(id);
    if (!session || session.userId !== userId) return Promise.resolve(false);
    return Promise.resolve(this.sessions.delete(id));
  }

  deleteAllForUserExcept(userId: string, keepSessionId: string): Promise<number> {
    let removed = 0;
    for (const session of [...this.sessions.values()]) {
      if (session.userId !== userId || session.id === keepSessionId) continue;
      this.sessions.delete(session.id);
      removed += 1;
    }
    return Promise.resolve(removed);
  }

  deleteExpired(graceDays: number, limit: number): Promise<number> {
    const cutoff = Date.now() - graceDays * MS_PER_DAY;
    const expired = [...this.sessions.values()]
      .filter((session) => session.expiresAt.getTime() < cutoff)
      .slice(0, limit);
    expired.forEach(({ id }) => this.sessions.delete(id));
    return Promise.resolve(expired.length);
  }

  size(): number {
    return this.sessions.size;
  }
}
