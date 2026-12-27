import { Inject, Injectable } from '@nestjs/common';
import type { SessionRevokerPort } from './contract';
import { SESSION_REPOSITORY, type SessionRepositoryPort } from './session-repository.port';

@Injectable()
export class SessionRevoker implements SessionRevokerPort {
  constructor(@Inject(SESSION_REPOSITORY) private readonly sessions: SessionRepositoryPort) {}

  revokeAll(userId: string): Promise<number> {
    return this.sessions.deleteAllForUser(userId);
  }
}
