import type { SqlRunner } from './sql-runner';

export interface ReportedEvent {
  readonly eventType: string;
  readonly aggregateId: string;
  readonly organizationId: string | null;
  readonly payload: unknown;
}

export async function readReportedEvents(db: SqlRunner, stream: string): Promise<ReportedEvent[]> {
  const { rows } = await db.query<ReportedEvent>(
    `
    SELECT "eventType", "aggregateId", "organizationId", payload -> 'payload' AS payload
      FROM outbox_events
     WHERE split_part("eventType", '.', 1) = $1
     ORDER BY "createdAt", id`,
    [stream],
  );
  return rows;
}
