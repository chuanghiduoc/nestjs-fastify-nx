import { describe, it, expect, beforeEach, vi } from 'vitest';
import { DatabaseVacuumService } from './database-vacuum.service';

const mockPgClient = {
  on: vi.fn(),
  connect: vi.fn(),
  query: vi.fn(),
  end: vi.fn(),
};

// Hoisted by vitest above the `DatabaseVacuumService` import above, so the mock is in place before
// database-vacuum.service.ts's own `import { Client } from 'pg'` resolves. Must be a real constructor
// (not an arrow function) since the production code calls `new Client(...)`.
vi.mock('pg', () => ({
  Client: vi.fn().mockImplementation(function PgClientMock() {
    return mockPgClient;
  }),
}));

describe('DatabaseVacuumService', () => {
  const database = new DatabaseVacuumService();

  beforeEach(() => {
    mockPgClient.connect.mockReset().mockResolvedValue(undefined);
    mockPgClient.query.mockReset().mockResolvedValue(undefined);
    mockPgClient.end.mockReset().mockResolvedValue(undefined);
  });

  it('opens a dedicated connection, disables the statement timeout, then runs VACUUM ANALYZE', async () => {
    await database.vacuum();

    expect(mockPgClient.connect).toHaveBeenCalledOnce();
    expect(mockPgClient.query).toHaveBeenNthCalledWith(1, 'SET statement_timeout = 0');
    expect(mockPgClient.query).toHaveBeenNthCalledWith(2, 'VACUUM ANALYZE');
    expect(mockPgClient.end).toHaveBeenCalledOnce();
  });

  it('closes the connection even when VACUUM fails', async () => {
    mockPgClient.query
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('VACUUM failed'));

    await expect(database.vacuum()).rejects.toThrow('VACUUM failed');

    expect(mockPgClient.end).toHaveBeenCalledOnce();
  });

  it('completes when only the close of the connection fails', async () => {
    mockPgClient.end.mockRejectedValue(new Error('close failed'));

    await expect(database.vacuum()).resolves.toBeUndefined();
  });
});
