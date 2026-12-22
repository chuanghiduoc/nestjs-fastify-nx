import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { CommandBus } from '@nestjs/cqrs';
import type { LeaderJobRunner } from '../leadership/leader-job.runner';
import { CleanupTask } from './cleanup.task';

const mockPgClient = {
  connect: vi.fn(),
  query: vi.fn(),
  end: vi.fn(),
};

// Hoisted by vitest above the `CleanupTask` import above, so the mock is in place before
// cleanup.task.ts's own `import { Client } from 'pg'` resolves. Must be a real constructor
// (not an arrow function) since the production code calls `new Client(...)`.
vi.mock('pg', () => ({
  Client: vi.fn().mockImplementation(function PgClientMock() {
    return mockPgClient;
  }),
}));

describe('CleanupTask.vacuumDatabase', () => {
  const jobs = { run: (_label: string, job: () => Promise<unknown>) => job() };
  const task = new CleanupTask(jobs as unknown as LeaderJobRunner, {} as CommandBus);

  beforeEach(() => {
    mockPgClient.connect.mockReset().mockResolvedValue(undefined);
    mockPgClient.query.mockReset().mockResolvedValue(undefined);
    mockPgClient.end.mockReset().mockResolvedValue(undefined);
  });

  it('opens a dedicated connection, disables the statement timeout, then runs VACUUM ANALYZE', async () => {
    await task.vacuumDatabase();

    expect(mockPgClient.connect).toHaveBeenCalledOnce();
    expect(mockPgClient.query).toHaveBeenNthCalledWith(1, 'SET statement_timeout = 0');
    expect(mockPgClient.query).toHaveBeenNthCalledWith(2, 'VACUUM ANALYZE');
    expect(mockPgClient.end).toHaveBeenCalledOnce();
  });

  it('closes the connection even when VACUUM fails', async () => {
    mockPgClient.query
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('VACUUM failed'));

    await expect(task.vacuumDatabase()).rejects.toThrow('VACUUM failed');

    expect(mockPgClient.end).toHaveBeenCalledOnce();
  });

  it('completes when only the close of the connection fails', async () => {
    mockPgClient.end.mockRejectedValue(new Error('close failed'));

    await expect(task.vacuumDatabase()).resolves.toBeUndefined();
  });
});
