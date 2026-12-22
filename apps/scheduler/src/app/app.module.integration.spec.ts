import { Test, type TestingModule } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PrismaService } from '@nestjs-fastify-nx/infra/database';
import { DeadLetterMonitorService } from '@nestjs-fastify-nx/infra/redis';
import { LivenessProbeService } from '@nestjs-fastify-nx/infra/observability';
import { generateId, USER_STATUS } from '@nestjs-fastify-nx/shared';
import { createMigratedTestDatabase, type TestDatabase } from '@nestjs-fastify-nx/testing';
import { STORAGE_PORT } from '@nestjs-fastify-nx/core';
import { LeaderJobRunner } from './leadership/leader-job.runner';
import { SchedulerLeaderService } from './leadership/scheduler-leader.service';
import { CleanupTask } from './tasks/cleanup.task';
import { InvitationCleanupTask } from './tasks/invitation-cleanup.task';
import { NotificationCleanupTask } from './tasks/notification-cleanup.task';
import { OutboxCleanupTask } from './tasks/outbox-cleanup.task';
import { SessionCleanupTask } from './tasks/session-cleanup.task';
import { StoredFileCleanupTask } from './tasks/stored-file-cleanup.task';
import { UploadVerificationRecoveryTask } from './tasks/upload-verification-recovery.task';
import { VerificationCleanupTask } from './tasks/verification-cleanup.task';

const UNREACHABLE_PORT = '1';
const LONG_AGO = new Date('2000-01-01T00:00:00.000Z');

describe('scheduler AppModule (integration)', () => {
  const storage = { head: vi.fn(), delete: vi.fn().mockResolvedValue(undefined) };
  let database: TestDatabase;
  let scheduler: TestingModule;
  let prisma: PrismaService;

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    vi.stubEnv('DATABASE_URL', database.url);
    vi.stubEnv('DATABASE_DIRECT_URL', '');
    vi.stubEnv('DB_PASSWORD_FILE', '');
    vi.stubEnv('REDIS_QUEUE_HOST', '127.0.0.1');
    vi.stubEnv('REDIS_QUEUE_PORT', UNREACHABLE_PORT);
    vi.stubEnv('STORED_FILE_FINALIZING_STALE_MINUTES', '90');
    const { AppModule } = await import('./app.module');
    scheduler = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(SchedulerLeaderService)
      .useValue({ isLeader: () => true })
      .overrideProvider(STORAGE_PORT)
      .useValue(storage)
      .overrideProvider(DeadLetterMonitorService)
      .useValue({})
      .overrideProvider(LivenessProbeService)
      .useValue({})
      .compile();
    await scheduler.init();
    prisma = scheduler.get(PrismaService, { strict: false });
  }, 90_000);

  afterAll(async () => {
    try {
      await scheduler?.close();
    } finally {
      vi.unstubAllEnvs();
      await database?.drop();
    }
  });

  async function seedExpiredRows() {
    const userId = generateId();
    const organizationId = generateId();
    await prisma.db.user.createMany({
      data: [
        { id: userId, name: 'Active', email: 'active@scheduler.local' },
        {
          name: 'Inactive',
          email: 'inactive@scheduler.local',
          status: USER_STATUS.INACTIVE,
          statusChangedAt: LONG_AGO,
        },
      ],
    });
    await prisma.db.organization.create({
      data: { id: organizationId, name: 'Scheduler', slug: 'scheduler' },
    });
    await prisma.db.session.create({ data: { userId, token: 'expired', expiresAt: LONG_AGO } });
    await prisma.db.verification.create({
      data: { identifier: 'expired', value: 'expired', expiresAt: LONG_AGO },
    });
    await prisma.db.invitation.create({
      data: {
        organizationId,
        inviterId: userId,
        email: 'guest@scheduler.local',
        expiresAt: LONG_AGO,
      },
    });
    await prisma.db.notification.create({
      data: {
        id: generateId(),
        organizationId,
        userId,
        type: 't',
        title: 't',
        body: 'b',
        readAt: LONG_AGO,
        createdAt: LONG_AGO,
      },
    });
    await prisma.db.storedFile.create({
      data: {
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
      },
    });
    const outboxEventId = generateId();
    await prisma.db.outboxEvent.create({
      data: {
        id: outboxEventId,
        aggregateId: userId,
        eventType: 'users.registered',
        payload: {},
        processedAt: LONG_AGO,
        createdAt: LONG_AGO,
      },
    });
    return { outboxEventId };
  }

  async function runEveryJob(): Promise<void> {
    const cleanup = scheduler.get(CleanupTask);
    const files = scheduler.get(StoredFileCleanupTask);
    const outbox = scheduler.get(OutboxCleanupTask);
    await outbox.purgeOldOutboxEvents();
    await outbox.purgeParkedOutboxEvents();
    await scheduler.get(SessionCleanupTask).purgeExpiredSessions();
    await scheduler.get(VerificationCleanupTask).purgeExpiredVerifications();
    await scheduler.get(InvitationCleanupTask).purgeExpiredInvitations();
    await scheduler.get(NotificationCleanupTask).purgeReadNotifications();
    await files.cleanup();
    await files.expireStaged();
    await files.cleanupOrphaned();
    await files.purgeSoftDeleted();
    await scheduler.get(UploadVerificationRecoveryTask).recover();
    await cleanup.purgeInactiveUsers();
    await cleanup.ensureAuditLogPartitions();
    await cleanup.purgeAuditLogPartitions();
    await cleanup.vacuumDatabase();
  }

  it('reaches the context that owns the data from every scheduled job', async () => {
    const { outboxEventId } = await seedExpiredRows();
    const runner = scheduler.get(LeaderJobRunner, { strict: false });
    const error = vi.spyOn(runner['logger'], 'error');

    await runEveryJob();

    expect(error.mock.calls).toEqual([]);
    expect(storage.delete.mock.calls).toEqual([['files/expired.png', 'uploads']]);
    await expect(prisma.db.user.findMany({ select: { name: true } })).resolves.toEqual([
      { name: 'Active' },
    ]);
    const remaining = await Promise.all([
      prisma.db.session.count(),
      prisma.db.verification.count(),
      prisma.db.invitation.count(),
      prisma.db.notification.count(),
      prisma.db.storedFile.count(),
      prisma.db.outboxEvent.count({ where: { id: outboxEventId } }),
    ]);
    expect(remaining).toEqual([0, 0, 0, 0, 0, 0]);
  });
}, 90_000);
