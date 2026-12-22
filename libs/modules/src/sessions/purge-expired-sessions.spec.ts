import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { generateId } from '@nestjs-fastify-nx/shared';
import { InMemorySessionRepository } from './in-memory-session-repository';
import { PurgeExpiredSessionsHandler } from './purge-expired-sessions';

const MS_PER_DAY = 86_400_000;

function sessionExpired(daysAgo: number) {
  const createdAt = new Date(0);
  return {
    id: generateId(),
    userId: generateId(),
    ipAddress: null,
    userAgent: null,
    expiresAt: new Date(Date.now() - daysAgo * MS_PER_DAY),
    createdAt,
    updatedAt: createdAt,
  };
}

describe('PurgeExpiredSessionsHandler', () => {
  let sessions: InMemorySessionRepository;

  beforeEach(() => {
    vi.stubEnv('SESSION_PURGE_GRACE_DAYS', '2');
    vi.stubEnv('SESSION_PURGE_BATCH_SIZE', '2');
    sessions = new InMemorySessionRepository();
    [5, 4, 3, 1].forEach((daysAgo) => sessions.seed(sessionExpired(daysAgo)));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('continues past the first batch and keeps a session within its grace period', async () => {
    await expect(new PurgeExpiredSessionsHandler(sessions).execute()).resolves.toBe(3);
    expect(sessions.size()).toBe(1);
  });

  it('stops at the maximum number of batches of one run', async () => {
    vi.stubEnv('SESSION_PURGE_MAX_BATCHES', '1');

    await expect(new PurgeExpiredSessionsHandler(sessions).execute()).resolves.toBe(2);
  });
});
