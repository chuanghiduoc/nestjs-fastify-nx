import { describe, expect, it, vi } from 'vitest';
import { RecordAuditLogHandler } from './record-audit-log';
import { RecordAuditLogCommand, type RecordAuditLogInput } from './record-audit-log';
import type { AuditLogRepositoryPort } from '../../domain/ports/audit-log-repository.port';
import type { AuditLog } from '../../domain/entities/audit-log.entity';

const EVT_ID = '00000000-0000-4000-8000-000000000001';

const emptyPage = { items: [], hasMore: false };

function buildHandler() {
  const repository: AuditLogRepositoryPort = {
    append: vi.fn().mockResolvedValue(undefined),
    findAllCursor: vi.fn().mockResolvedValue(emptyPage),
  };
  return { handler: new RecordAuditLogHandler(repository), repository };
}

function buildCommand(overrides: Partial<RecordAuditLogInput> = {}): RecordAuditLogCommand {
  return new RecordAuditLogCommand({
    eventId: EVT_ID,
    organizationId: null,
    userId: 'user-123',
    action: 'users.registered',
    resource: 'user',
    metadata: { email: 'a@example.com', eventId: EVT_ID },
    ipAddress: '203.0.113.5',
    userAgent: 'curl/8',
    occurredAt: new Date('2026-04-28T10:00:00.000Z'),
    ...overrides,
  });
}

describe('RecordAuditLogHandler', () => {
  it('derives the entity id from the command eventId so redelivery is idempotent', async () => {
    const { handler, repository } = buildHandler();

    await handler.execute(buildCommand({ eventId: EVT_ID, metadata: {} }));

    const persisted = (repository.append as ReturnType<typeof vi.fn>).mock.calls[0][0] as AuditLog;
    // Entity id equals the outbox eventId so a redelivered event maps to the same PK
    // (the repository treats the resulting P2002 as a no-op).
    expect(persisted.id).toBe(EVT_ID);
  });
});
