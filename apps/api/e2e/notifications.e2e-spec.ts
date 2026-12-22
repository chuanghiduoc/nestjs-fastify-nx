import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { generateId, SYSTEM_ROLES } from '@nestjs-fastify-nx/shared';
import { createTestApp, type TestAppContext } from './test-app';
import { join, signUp, type Actor } from './security/security-helpers';

const NOTIFICATIONS = '/api/v1/notifications';
const BASE_TIME = Date.parse('2026-01-01T00:00:00.000Z');
const MINUTE_MS = 60_000;

describe('Notifications E2E', () => {
  let ctx: TestAppContext;
  let sequence = 0;

  beforeAll(async () => {
    ctx = await createTestApp();
  }, 60_000);

  beforeEach(async () => {
    await ctx.cleaner.truncateAll();
  });

  async function notify(userId: string, organizationId: string): Promise<string> {
    const id = generateId();
    sequence += 1;
    await ctx.prisma.db.notification.create({
      data: {
        id,
        userId,
        organizationId,
        type: 'e2e',
        title: 'Title',
        body: 'Body',
        createdAt: new Date(BASE_TIME + sequence * MINUTE_MS),
      },
    });
    return id;
  }

  async function idsOf(actor: Actor, query: object = {}): Promise<string[]> {
    const res = await request(ctx.app.getHttpServer())
      .get(NOTIFICATIONS)
      .query(query)
      .set('Cookie', actor.cookie)
      .expect(200);
    return res.body.data.map((notification: { id: string }) => notification.id);
  }

  it('lists and marks read only the notifications of the caller in the active organization', async () => {
    const server = ctx.app.getHttpServer();
    const owner = await signUp(ctx, 'notified');
    const colleague = await signUp(ctx, 'colleague');
    const personalOrganizationId = colleague.organizationId;
    await join(ctx, owner, colleague, SYSTEM_ROLES.MEMBER);
    const older = await notify(colleague.userId, owner.organizationId);
    const newer = await notify(colleague.userId, owner.organizationId);
    const elsewhere = await notify(colleague.userId, personalOrganizationId);
    const ofOwner = await notify(owner.userId, owner.organizationId);

    expect(await idsOf(colleague)).toEqual([newer, older]);

    await request(server)
      .post(`${NOTIFICATIONS}/${older}/read`)
      .set('Cookie', colleague.cookie)
      .expect(204);
    for (const id of [ofOwner, elsewhere]) {
      await request(server)
        .post(`${NOTIFICATIONS}/${id}/read`)
        .set('Cookie', colleague.cookie)
        .expect(404);
    }

    expect(await idsOf(colleague, { unreadOnly: true })).toEqual([newer]);
    expect(await idsOf(owner, { unreadOnly: true })).toEqual([ofOwner]);
  });
});
