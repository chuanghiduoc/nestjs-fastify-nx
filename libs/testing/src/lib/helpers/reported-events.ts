import type { CleanerDatabase } from './database-cleaner';

export interface ReportedEvent {
  readonly eventType: string;
  readonly aggregateId: string;
  readonly organizationId: string | null;
  readonly payload: unknown;
}

export function readReportedEvents(db: CleanerDatabase, stream: string): Promise<ReportedEvent[]> {
  return db.$queryRaw<ReportedEvent[]>`
    SELECT "eventType", "aggregateId", "organizationId", payload -> 'payload' AS payload
      FROM outbox_events
     WHERE split_part("eventType", '.', 1) = ${stream}
     ORDER BY "createdAt", id`;
}
