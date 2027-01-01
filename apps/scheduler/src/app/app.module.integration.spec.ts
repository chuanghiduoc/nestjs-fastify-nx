import { ConfigService } from '@nestjs/config';
import { DiscoveryService } from '@nestjs/core';
import { SchedulerRegistry } from '@nestjs/schedule';
import { Test, type TestingModule } from '@nestjs/testing';
import * as Sentry from '@sentry/nestjs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import { DeadLetterMonitorService } from '@nestjs-fastify-nx/infra/redis';
import { LivenessProbeService, startSentry } from '@nestjs-fastify-nx/infra/observability';
import { DOMAIN_EVENTS, generateId, USER_STATUS } from '@nestjs-fastify-nx/shared';
import {
  createMigratedTestDatabase,
  schedulerRoleUrl,
  startRecordingServer,
  type RecordingServer,
  type TestDatabase,
  withDatabase,
} from '@nestjs-fastify-nx/testing';
import { STORAGE_PORT } from '@nestjs-fastify-nx/core';
import { LeaderJobRunner } from './leadership/leader-job.runner';
import { SchedulerLeaderService } from './leadership/scheduler-leader.service';
import { CleanupTask } from './tasks/cleanup.task';
import type { SchedulerEnvConfig } from '../config/env.validation';

const UNREACHABLE_PORT = '1';
const NIGHTS = 3;
const SENTRY_FLUSH_TIMEOUT_MS = 5_000;
const RELAY_TIMEOUT_MS = 20_000;
const LONG_AGO = new Date('2000-01-01T00:00:00.000Z');
const CRON_METADATA = 'SCHEDULE_CRON_OPTIONS';

type CronTask = Record<string, () => Promise<void>>;

function cronJobsOf(instance: unknown): { name: string; run: () => Promise<void> }[] {
  if (typeof instance !== 'object' || instance === null) return [];
  const task = instance as CronTask;
  const prototype = Object.getPrototypeOf(task) as CronTask | null;
  return Object.entries(Object.getOwnPropertyDescriptors(prototype ?? {}))
    .filter(
      ([, { value }]) => typeof value === 'function' && Reflect.hasMetadata(CRON_METADATA, value),
    )
    .map(([method]) => ({
      name: `${task.constructor.name}.${method}`,
      run: () => task[method](),
    }));
}

describe('scheduler AppModule (integration)', () => {
  const storage = { head: vi.fn(), delete: vi.fn().mockResolvedValue(undefined) };
  const deadLetters = { check: vi.fn(), reconcile: vi.fn() };
  let database: TestDatabase;
  let scheduler: TestingModule;
  let prisma: PrismaService;
  let sentry: RecordingServer;

  const auditPartitions = () =>
    withDatabase(database.url, async (db) => {
      const { rows } = await db.query<{ name: string }>(`
      SELECT inhrelid::regclass::text AS name
        FROM pg_inherits
       WHERE inhparent = 'audit_logs'::regclass`);
      return rows;
    });

  async function dropAuditPartitions(): Promise<void> {
    await withDatabase(database.url, (db) =>
      db.query(`
      SELECT public.drop_expired_audit_log_partitions((NOW() + INTERVAL '1 year')::date)`),
    );
    await expect(auditPartitions()).resolves.toEqual([]);
  }

  beforeAll(async () => {
    [database, sentry] = await Promise.all([createMigratedTestDatabase(), startRecordingServer()]);
    vi.stubEnv('DB_PASSWORD_FILE', '');
    vi.stubEnv('DATABASE_URL', database.url);
    prisma = new PrismaService();
    await prisma.onModuleInit();
    await dropAuditPartitions();
    vi.stubEnv('DATABASE_URL', schedulerRoleUrl(database.url));
    vi.stubEnv('DATABASE_DIRECT_URL', '');
    vi.stubEnv('REDIS_QUEUE_HOST', '127.0.0.1');
    vi.stubEnv('REDIS_QUEUE_PORT', UNREACHABLE_PORT);
    vi.stubEnv('STORED_FILE_FINALIZING_STALE_MINUTES', '90');
    vi.stubEnv('SENTRY_DSN', `http://public@${sentry.host}/1`);
    vi.stubEnv('SENTRY_TRACES_SAMPLE_RATE', '0');
    const { AppModule } = await import('./app.module');
    startSentry({ serviceName: 'scheduler', reportsRepeatedErrors: true });
    scheduler = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(SchedulerLeaderService)
      .useValue({ isLeader: () => true })
      .overrideProvider(STORAGE_PORT)
      .useValue(storage)
      .overrideProvider(DeadLetterMonitorService)
      .useValue(deadLetters)
      .overrideProvider(LivenessProbeService)
      .useValue({})
      .compile();
    await scheduler.init();
  }, 90_000);

  afterAll(async () => {
    try {
      await scheduler?.close();
    } finally {
      vi.unstubAllEnvs();
      await prisma?.onApplicationShutdown();
      await database?.drop();
      await Sentry.close(SENTRY_FLUSH_TIMEOUT_MS);
      await sentry?.close();
    }
  });

  async function seedExpiredRows() {
    const userId = generateId();
    const organizationId = generateId();
    await prisma.db.orm.public.User.createAll([
      { id: userId, name: 'Active', email: 'active@scheduler.local' },
      {
        name: 'Inactive',
        email: 'inactive@scheduler.local',
        status: USER_STATUS.INACTIVE,
        statusChangedAt: LONG_AGO,
      },
    ]);
    await prisma.db.orm.public.Organization.create({
      id: organizationId,
      name: 'Scheduler',
      slug: 'scheduler',
    });
    const { id: abandonedId } = await prisma.db.orm.public.Organization.create({
      name: 'Abandoned',
      slug: 'abandoned',
      createdAt: LONG_AGO,
    });
    const { id: scheduledId } = await prisma.db.orm.public.Organization.create({
      name: 'Closing',
      slug: 'closing',
    });
    await prisma.db.orm.public.Member.create({
      organizationId: scheduledId,
      userId,
      role: 'owner',
    });
    await prisma.db.orm.public.OrganizationDeletion.create({
      organizationId: scheduledId,
      deleteAfter: LONG_AGO,
    });
    await prisma.db.orm.public.Session.create({ userId, token: 'expired', expiresAt: LONG_AGO });
    await prisma.db.orm.public.Verification.create({
      identifier: 'expired',
      value: 'expired',
      expiresAt: LONG_AGO,
    });
    await prisma.db.orm.public.Invitation.create({
      organizationId,
      inviterId: userId,
      email: 'guest@scheduler.local',
      expiresAt: LONG_AGO,
    });
    await prisma.db.orm.public.Notification.create({
      id: generateId(),
      organizationId,
      userId,
      type: 't',
      title: 't',
      body: 'b',
      readAt: LONG_AGO,
      createdAt: LONG_AGO,
    });
    await prisma.db.orm.public.StoredFile.create({
      id: generateId(),
      organizationId,
      userId,
      sourceKey: 'uploads/expired.png',
      key: 'files/expired.png',
      bucket: 'uploads',
      contentType: 'image/png',
      size: 1,
      etag: 'expired',
      status: 'READY',
      deletedAt: LONG_AGO,
    });
    const outboxEventId = generateId();
    await prisma.db.orm.public.OutboxEvent.create({
      id: outboxEventId,
      aggregateId: userId,
      eventType: 'users.registered',
      payload: {},
      processedAt: LONG_AGO,
      createdAt: LONG_AGO,
    });
    return { outboxEventId, abandonedId };
  }

  async function runEveryJob(): Promise<string[]> {
    const jobs = scheduler
      .get(DiscoveryService, { strict: false })
      .getProviders()
      .flatMap(({ instance }) => cronJobsOf(instance));
    for (const { run } of jobs) await run();
    return jobs.map(({ name }) => name);
  }

  it('creates the missing audit partitions when the scheduler starts', async () => {
    await expect(auditPartitions()).resolves.toHaveLength(3);
  });

  it('runs every scheduled job with the privileges of the scheduler role', async () => {
    const { outboxEventId, abandonedId } = await seedExpiredRows();
    const runner = scheduler.get(LeaderJobRunner, { strict: false });
    const error = vi.spyOn(runner['logger'], 'error');

    const jobs = await runEveryJob();

    expect(jobs).toContain('InvitationCleanupTask.purgeExpiredInvitations');
    expect(error.mock.calls).toEqual([]);
    expect(storage.delete.mock.calls).toEqual([['files/expired.png', 'uploads']]);
    await expect(prisma.db.orm.public.User.select('name').all()).resolves.toEqual([
      { name: 'Active' },
    ]);
    const organizations = await prisma.db.orm.public.Organization.select('slug').all();
    expect(organizations.map(({ slug }) => slug).sort()).toEqual(['abandoned', 'scheduler']);
    await expect(prisma.db.orm.public.OrganizationDeletion.all()).resolves.toMatchObject([
      { organizationId: abandonedId, deleteAfter: expect.any(Date) },
    ]);
    const remaining = await Promise.all([
      prisma.db.orm.public.Session.aggregate((rows) => ({ total: rows.count() })).then(
        ({ total }) => total,
      ),
      prisma.db.orm.public.Verification.aggregate((rows) => ({ total: rows.count() })).then(
        ({ total }) => total,
      ),
      prisma.db.orm.public.Invitation.aggregate((rows) => ({ total: rows.count() })).then(
        ({ total }) => total,
      ),
      prisma.db.orm.public.Notification.aggregate((rows) => ({ total: rows.count() })).then(
        ({ total }) => total,
      ),
      prisma.db.orm.public.StoredFile.aggregate((rows) => ({ total: rows.count() })).then(
        ({ total }) => total,
      ),
      prisma.db.orm.public.OutboxEvent.where({ id: outboxEventId })
        .aggregate((rows) => ({ total: rows.count() }))
        .then(({ total }) => total),
    ]);
    expect(remaining).toEqual([0, 0, 0, 0, 0, 0]);
  });

  it('reports each cron run that failed to Sentry one time, with its label', async () => {
    const runner = scheduler.get(LeaderJobRunner, { strict: false });

    const fail = () => Promise.reject(new Error('purge failed'));
    for (let night = 0; night < NIGHTS; night += 1) await runner.run('Broken job', fail);
    await Sentry.flush(SENTRY_FLUSH_TIMEOUT_MS);

    const reports = sentry.bodies.filter((body) => body.includes('purge failed'));
    expect(reports).toHaveLength(NIGHTS);
    for (const report of reports) expect(report).toContain('"cron":"Broken job"');
  });

  it('delivers an outbox event to each listener with the privileges of the scheduler role', async () => {
    const userId = generateId();
    const organizationId = generateId();
    await prisma.db.orm.public.User.create({
      id: userId,
      name: 'Member',
      email: 'member@scheduler.local',
    });
    await prisma.db.orm.public.Organization.create({
      id: organizationId,
      name: 'Relay',
      slug: 'relay',
    });

    await prisma.db.orm.public.Member.create({ organizationId, userId, role: 'owner' });

    await vi.waitFor(async () => {
      await expect(
        prisma.db.orm.public.OutboxEvent.where({ organizationId, processedAt: null })
          .aggregate((rows) => ({ total: rows.count() }))
          .then(({ total }) => total),
      ).resolves.toBe(0);
    }, RELAY_TIMEOUT_MS);
    await expect(
      prisma.db.orm.public.Notification.where({ organizationId, userId })
        .aggregate((rows) => ({ total: rows.count() }))
        .then(({ total }) => total),
    ).resolves.toBe(1);
    await expect(
      prisma.db.orm.public.AuditLog.where({
        organizationId,
        action: DOMAIN_EVENTS.ORGANIZATIONS_MEMBER_ADDED,
      })
        .aggregate((rows) => ({ total: rows.count() }))
        .then(({ total }) => total),
    ).resolves.toBe(1);
  });

  it('creates a missing audit partition before an outbox event uses up its retries', () => {
    const config = scheduler.get<ConfigService<SchedulerEnvConfig, true>>(ConfigService);
    const attempts = config.get('OUTBOX_MAX_ATTEMPTS', { infer: true });
    const baseMs = config.get('OUTBOX_RETRY_BASE_MS', { infer: true });
    const maxMs = config.get('OUTBOX_RETRY_MAX_MS', { infer: true });
    const retriesLastMs = Array.from({ length: attempts - 1 }, (_, wait) =>
      Math.min(baseMs * 2 ** wait, maxMs),
    ).reduce((total, wait) => total + wait, 0);
    const { cronTime } = Reflect.getMetadata(
      CRON_METADATA,
      CleanupTask.prototype.ensureAuditLogPartitions,
    ) as { cronTime: string };
    const jobs = [...scheduler.get(SchedulerRegistry, { strict: false }).getCronJobs().values()];
    const job = jobs.find((candidate) => candidate.cronTime.source === cronTime);
    const [first, second] = (job?.nextDates(2) ?? []).map((date) => date.toMillis());

    expect(second - first).toBeLessThan(retriesLastMs);
  });
}, 90_000);
