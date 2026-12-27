import {
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
  Optional,
} from '@nestjs/common';
import { not, or } from '@prisma/orm-postgres/orm-client';
import {
  PrismaService,
  startsWithPattern,
  type OutboxEvent,
} from '@nestjs-fastify-nx/infra/database';
import { isDomainException, type DomainEvent } from '@nestjs-fastify-nx/core';
import { positiveIntEnv, safeErrorSummary, withTimeout } from '@nestjs-fastify-nx/shared';
import { EventBusService, MISSING_LISTENER_ERROR, MissingListenerError } from './event-bus.service';
import { OUTBOX_SCHEMA_VERSION } from './outbox-schema-version';
import { formatEnvelopeIssues, outboxEnvelopeSchema } from './outbox-envelope';
import { OUTBOX_RELAY_LEADERSHIP, type OutboxRelayLeadership } from './outbox-relay-leadership';

type OutboxRow = Pick<
  OutboxEvent,
  'id' | 'organizationId' | 'eventType' | 'aggregateId' | 'payload' | 'attempts'
>;

type OutboxRowChanges = Partial<
  Pick<OutboxEvent, 'attempts' | 'lastError' | 'nextAttemptAt' | 'processedAt'>
>;

const PARKED_REVIEW_INTERVAL_MS = 60_000;
const MAX_OUTBOX_ERROR_MESSAGE_LENGTH = 2_000;
const VERSION_SKEW_ERROR = 'Unsupported outbox schemaVersion';
const VERSION_SKEW_PATTERN = startsWithPattern(VERSION_SKEW_ERROR);
const MISSING_LISTENER_PATTERN = startsWithPattern(MISSING_LISTENER_ERROR);
const UNPARKED = { attempts: 0, lastError: null, nextAttemptAt: null };
const LISTENER_HOLD_TIMEOUT_FACTOR = 10;

// Three-stage dispatch: CLAIM tx (FOR UPDATE SKIP LOCKED) → PUBLISH (no tx) → MARK tx (per-row).
// Lock windows stay short and a poison-pill listener cannot roll back an entire batch.
type OutboxEnvelope =
  | { readonly kind: 'event'; readonly event: DomainEvent }
  | { readonly kind: 'refused'; readonly reason: string };

function readEnvelope(row: OutboxRow): OutboxEnvelope {
  const parsed = outboxEnvelopeSchema.safeParse(row.payload);
  if (!parsed.success) {
    return {
      kind: 'refused',
      reason: `Invalid outbox payload envelope — ${formatEnvelopeIssues(parsed.error)}`,
    };
  }
  const payload = parsed.data;

  // Reject envelopes newer than this relay understands rather than silently deserialising a shape
  // we cannot interpret. Retrying cannot help — only a relay deploy can — so park it.
  const version = payload.schemaVersion ?? 1;
  if (version > OUTBOX_SCHEMA_VERSION) {
    return {
      kind: 'refused',
      reason: `${VERSION_SKEW_ERROR}=${version} (relay supports up to ${OUTBOX_SCHEMA_VERSION}) — producer/consumer deploy skew`,
    };
  }

  return {
    kind: 'event',
    event: {
      eventId: payload.eventId,
      eventType: row.eventType,
      aggregateId: row.aggregateId,
      occurredAt: new Date(payload.occurredAt),
      payload: payload.payload,
      organizationId: row.organizationId,
    },
  };
}

function describeFailure(err: unknown): string {
  if (isDomainException(err)) return `${err.code}: ${err.title}`;
  return err instanceof MissingListenerError ? err.message : safeErrorSummary(err);
}

@Injectable()
export class OutboxRelayService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(OutboxRelayService.name);
  private readonly pollIntervalMs = positiveIntEnv('OUTBOX_POLL_INTERVAL_MS', 1_000);
  private readonly batchSize = positiveIntEnv('OUTBOX_BATCH_SIZE', 50);
  private readonly maxBatchesPerTick = positiveIntEnv('OUTBOX_MAX_BATCHES_PER_TICK', 20);
  private readonly dispatchConcurrency = positiveIntEnv('OUTBOX_DISPATCH_CONCURRENCY', 8);
  private readonly maxAttempts = positiveIntEnv('OUTBOX_MAX_ATTEMPTS', 10);
  private readonly txTimeoutMs = positiveIntEnv('OUTBOX_TX_TIMEOUT_MS', 30_000);
  private readonly dispatchTimeoutMs = positiveIntEnv('OUTBOX_DISPATCH_TIMEOUT_MS', 30_000);
  // Exponential backoff between delivery attempts. Without it the relay re-claims a failing row on
  // every poll tick, so a downstream outage lasting only maxAttempts × pollInterval (10s at the
  // defaults) exhausts the whole retry budget of every pending event and parks them as permanently
  // stuck.
  //
  // The delay uses the PRE-increment attempt count: `min(base × 2^attempts, cap)`, so the wait after
  // the Nth attempt is `base × 2^(N-1)`. At the defaults that is 2, 4, 8, 16, 32, 64, 128, 256, then
  // capped at 300 — the 1st and 10th attempts are ~13.5 minutes apart. The delay stamped by the 10th
  // attempt is never consumed: `attempts < maxAttempts` is already false, so the row is parked.
  private readonly retryBaseMs = positiveIntEnv('OUTBOX_RETRY_BASE_MS', 2_000);
  private readonly retryMaxMs = positiveIntEnv('OUTBOX_RETRY_MAX_MS', 300_000);
  private timer?: NodeJS.Timeout;
  private inFlight?: Promise<number>;
  private running = false;
  private stopped = false;
  private lastParkedReviewAt?: number;
  private readonly listenersStillRunning = new Map<string, Promise<void>>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly bus: EventBusService,
    @Optional()
    @Inject(OUTBOX_RELAY_LEADERSHIP)
    private readonly leadership?: OutboxRelayLeadership,
  ) {}

  onApplicationBootstrap(): void {
    this.timer = setInterval(() => {
      if (this.inFlight) return;
      this.inFlight = this.tick()
        .catch((err: unknown) => {
          // A transient claim/query failure must not become an unhandled rejection that kills the
          // scheduler process. The next interval retries and the outbox rows remain durable.
          this.logger.error({ err }, 'Outbox relay tick failed');
          return 0;
        })
        .finally(() => {
          this.inFlight = undefined;
        });
    }, this.pollIntervalMs);
    this.timer.unref();
    this.logger.log(
      `Outbox relay started — pollIntervalMs=${this.pollIntervalMs} batchSize=${this.batchSize} maxBatchesPerTick=${this.maxBatchesPerTick}`,
    );
  }

  async onModuleDestroy(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    await this.inFlight;
  }

  async tick(): Promise<number> {
    if (this.running) return 0;
    if (!this.mayClaim()) {
      this.lastParkedReviewAt = undefined;
      return 0;
    }
    this.running = true;
    try {
      const reviewParkedRows = this.parkedReviewDue();
      if (reviewParkedRows) {
        await this.redriveVersionSkewRows();
        await this.redriveRowsWithListener();
      }
      const dispatched = await this.drainBacklog();
      if (reviewParkedRows) await this.checkStuckRows();
      return dispatched;
    } finally {
      this.running = false;
    }
  }

  private parkedReviewDue(): boolean {
    const now = Date.now();
    if (
      this.lastParkedReviewAt !== undefined &&
      now - this.lastParkedReviewAt < PARKED_REVIEW_INTERVAL_MS
    ) {
      return false;
    }
    this.lastParkedReviewAt = now;
    return true;
  }

  private mayClaim(): boolean {
    return !this.stopped && (this.leadership?.isLeader() ?? true);
  }

  private async drainBacklog(): Promise<number> {
    let dispatched = 0;
    for (let batch = 0; batch < this.maxBatchesPerTick; batch++) {
      if (batch > 0 && !this.mayClaim()) break;
      const claimed = await this.claimBatch();
      // claimBatch() already incremented attempts for every claimed row, so each must be attempted
      // this tick or it silently burns a retry — a failed row is retried later, it doesn't block.
      dispatched += await this.dispatchClaimed(claimed);
      if (claimed.length < this.batchSize) break;
    }
    return dispatched;
  }

  /**
   * Different aggregates may publish concurrently. Events for one aggregate keep claim order within
   * a single batch; a failed row backs off and can be overtaken by later events for the same
   * aggregate, so consumers must tolerate per-aggregate reordering under failure.
   */
  private async dispatchClaimed(rows: OutboxRow[]): Promise<number> {
    const byAggregate = Map.groupBy(rows, (row) => row.aggregateId);
    const waiting = byAggregate.values();
    let succeeded = 0;
    const work = async (): Promise<void> => {
      for (const group of waiting) {
        for (const row of group) {
          if (await this.dispatchOne(row)) succeeded++;
        }
      }
    };
    const workers = Math.min(this.dispatchConcurrency, byAggregate.size);
    await Promise.all(Array.from({ length: workers }, work));
    return succeeded;
  }

  private async checkStuckRows(): Promise<void> {
    try {
      const { total: stuck } = await this.parkedRows()
        .where((row) => or(row.lastError.isNull(), not(row.lastError.like(VERSION_SKEW_PATTERN))))
        .aggregate((rows) => ({ total: rows.count() }));
      if (stuck > 0) {
        this.logger.warn(
          `Outbox has ${stuck} permanently-stuck row(s) (attempts >= maxAttempts=${this.maxAttempts}); manual intervention required`,
        );
      }
    } catch (err) {
      this.logger.error({ err }, 'Outbox stuck-row check failed');
    }
  }

  private async redriveVersionSkewRows(): Promise<void> {
    try {
      const redriven = await this.parkedRows()
        .where((row) => row.lastError.like(VERSION_SKEW_PATTERN))
        .where((row, { fns }) =>
          fns.raw`(${row.payload}->>'schemaVersion')::int <= ${OUTBOX_SCHEMA_VERSION}`.returns(
            'pg/bool@1',
          ),
        )
        .updateAndCount(UNPARKED);
      if (redriven > 0) {
        this.logger.warn(`Re-driving ${redriven} outbox row(s) parked by schema-version skew`);
      }
    } catch (err) {
      this.logger.error({ err }, 'Outbox schema-version re-drive failed');
    }
  }

  private async redriveRowsWithListener(): Promise<void> {
    try {
      const parked = this.parkedRows().where((row) => row.lastError.like(MISSING_LISTENER_PATTERN));
      const types = await parked.select('eventType').distinct('eventType').all();
      const known = types.map(({ eventType }) => eventType).filter((t) => this.bus.hasListener(t));
      if (known.length === 0) return;
      const count = await parked.where((row) => row.eventType.in(known)).updateAndCount(UNPARKED);
      this.logger.warn(`Re-driving ${count} outbox row(s) parked without a listener`);
    } catch (err) {
      this.logger.error({ err }, 'Outbox missing-listener re-drive failed');
    }
  }

  private parkedRows() {
    return this.prisma
      .writeTarget()
      .orm.public.OutboxEvent.where({ processedAt: null })
      .where((row) => row.attempts.gte(this.maxAttempts));
  }

  // The claim itself stamps the next visible time, so the backoff survives a relay that dies
  // mid-dispatch (an error-handler-only stamp would leave such a row claimable on the next tick).
  // `attempts` is the pre-increment value inside the UPDATE, so the first retry waits retryBaseMs.
  private async claimBatch(): Promise<OutboxRow[]> {
    return this.prisma.transaction(
      async (tx) => {
        const { id, organizationId, eventType, aggregateId, payload, attempts } =
          tx.sql.public.outbox_events.columns;
        const stillRunning = [...this.listenersStillRunning.keys()].join(',');
        return tx.query(
          tx.raw.sql`
           WITH locked AS (
             SELECT id
               FROM "outbox_events"
              WHERE "processedAt" IS NULL
                AND attempts < ${this.maxAttempts}
                AND ("nextAttemptAt" IS NULL OR "nextAttemptAt" <= NOW())
                AND NOT (id = ANY(string_to_array(${stillRunning}, ',')::uuid[]))
              ORDER BY "createdAt", id
              LIMIT ${this.batchSize}
              FOR UPDATE SKIP LOCKED
           ), claimed AS (
           UPDATE "outbox_events" o
              SET attempts = o.attempts + 1,
                  -- The exponent is clamped so a large OUTBOX_MAX_ATTEMPTS can never push
                  -- power(2, attempts) past float8 range; LEAST already caps the result anyway.
                  "nextAttemptAt" = NOW() + make_interval(
                    secs => LEAST(
                      ${this.retryBaseMs / 1000}::double precision * power(2, LEAST(o.attempts, 30)),
                      ${this.retryMaxMs / 1000}::double precision
                    )
                  )
             FROM locked
            WHERE o.id = locked.id
           RETURNING o.id, o."organizationId", o."eventType", o."aggregateId", o.payload, o.attempts,
                     o."createdAt"
           )
           SELECT id, "organizationId", "eventType", "aggregateId", payload, attempts
             FROM claimed
            ORDER BY "createdAt", id`
            .returnsRow({ id, organizationId, eventType, aggregateId, payload, attempts })
            .build(),
        );
      },
      { timeout: this.txTimeoutMs },
    );
  }

  private async dispatchOne(row: OutboxRow): Promise<boolean> {
    const envelope = readEnvelope(row);
    if (envelope.kind === 'refused') {
      this.logger.error(
        `Outbox dispatch skipped for ${row.eventType} (id=${row.id}) — ${envelope.reason}`,
      );
      await this.parkPermanently(row.id, envelope.reason);
      return false;
    }
    return (await this.deliver(row, envelope.event)) && this.confirmProcessed(row);
  }

  private async deliver(row: OutboxRow, event: DomainEvent): Promise<boolean> {
    let listenerSettled = false;
    const publish = Promise.resolve()
      .then(() => this.bus.publish(event))
      .finally(() => {
        listenerSettled = true;
      });
    try {
      await withTimeout(publish, this.dispatchTimeoutMs, 'Outbox dispatch');
      return true;
    } catch (err) {
      if (!listenerSettled) this.holdUntilListenerSettles(row, publish);
      await this.recordDispatchFailure(row, err);
      return false;
    }
  }

  private async recordDispatchFailure(row: OutboxRow, err: unknown): Promise<void> {
    const message = describeFailure(err);
    this.logger.error(
      { err, eventType: row.eventType, outboxId: row.id, attempt: row.attempts },
      'Outbox dispatch failed',
    );
    // A listener that rejected the event on a business rule will reject it identically forever.
    if (isDomainException(err) && err.permanent) {
      await this.parkPermanently(row.id, message);
      return;
    }
    await this.recordError(row.id, message);
  }

  private async confirmProcessed(row: OutboxRow): Promise<boolean> {
    try {
      await this.updateRow(row.id, {
        processedAt: new Date(),
        lastError: null,
        nextAttemptAt: null,
      });
      return true;
    } catch (err) {
      // Published but mark-processed failed — event WILL redeliver; listeners must be idempotent.
      this.logger.error(
        { err, eventType: row.eventType, outboxId: row.id },
        'Outbox row was published but mark-processed failed; event will be redelivered',
      );
      return false;
    }
  }

  private holdUntilListenerSettles(row: OutboxRow, publish: Promise<void>): void {
    this.listenersStillRunning.set(row.id, publish);
    const holdTimer = setTimeout(() => {
      if (!this.releaseHold(row.id, publish)) return;
      this.logger.error(
        { outboxId: row.id, eventType: row.eventType },
        'Outbox listener never settled; its row is released for another attempt',
      );
    }, this.dispatchTimeoutMs * LISTENER_HOLD_TIMEOUT_FACTOR);
    holdTimer.unref();
    publish
      .then(
        () =>
          this.logger.warn(
            { outboxId: row.id },
            'Outbox listener finished after its dispatch timeout',
          ),
        (err: unknown) =>
          this.logger.warn(
            { err, outboxId: row.id },
            'Outbox listener failed after its dispatch timeout',
          ),
      )
      .finally(() => {
        clearTimeout(holdTimer);
        this.releaseHold(row.id, publish);
      });
  }

  private releaseHold(id: string, publish: Promise<void>): boolean {
    if (this.listenersStillRunning.get(id) !== publish) return false;
    return this.listenersStillRunning.delete(id);
  }

  private async updateRow(id: string, changes: OutboxRowChanges): Promise<void> {
    const updated = await this.prisma
      .writeTarget()
      .orm.public.OutboxEvent.where({ id })
      .updateAndCount(changes);
    if (updated === 0) throw new Error(`Outbox row ${id} no longer exists`);
  }

  // A failure that waiting cannot fix must not consume the retry budget: parking the row at once
  // keeps the backoff window free for genuinely transient faults, and the stuck-row warning
  // surfaces it with an explanatory lastError.
  private async parkPermanently(id: string, message: string): Promise<void> {
    try {
      await this.updateRow(id, {
        lastError: message.slice(0, MAX_OUTBOX_ERROR_MESSAGE_LENGTH),
        attempts: this.maxAttempts,
      });
    } catch (err) {
      this.logger.error({ err, outboxId: id }, 'Failed to park outbox row');
    }
  }

  private async recordError(id: string, message: string): Promise<void> {
    try {
      await this.updateRow(id, { lastError: message.slice(0, MAX_OUTBOX_ERROR_MESSAGE_LENGTH) });
    } catch (err) {
      this.logger.error({ err, outboxId: id }, 'Failed to record outbox lastError');
    }
  }
}
