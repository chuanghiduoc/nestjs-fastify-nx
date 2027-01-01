import { Queue } from 'bullmq';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { EMAIL_TEMPLATES, redactSecretEmailBody, SYSTEM_ROLES } from '@nestjs-fastify-nx/shared';
import { createTestApp, type TestAppContext } from '../test-app';
import { join, mailedToken, mailsTo, signUp, type Actor } from './security-helpers';

const DELETION_PATH = '/api/v1/organizations/current/deletion';
const DAY_MS = 24 * 60 * 60 * 1000;

describe('Organization deletion', () => {
  let ctx: TestAppContext;

  beforeAll(async () => {
    ctx = await createTestApp();
  }, 120_000);

  beforeEach(async () => {
    await ctx.cleaner.truncateAll();
  });

  function send(method: 'delete' | 'get' | 'post', actor: Actor, path = '') {
    const server = request(ctx.app.getHttpServer());
    return server[method](DELETION_PATH + path).set('Cookie', actor.cookie);
  }

  const organizationExists = async ({ organizationId }: Actor) =>
    (await ctx.prisma.db.orm.public.Organization.where({ id: organizationId }).first()) !== null;

  it('does not delete an organization in one request', async () => {
    const owner = await signUp(ctx, 'one-request');

    const res = await request(ctx.app.getHttpServer())
      .post('/api/auth/organization/delete')
      .set('Cookie', owner.cookie)
      .send({ organizationId: owner.organizationId });

    expect(res.status).toBe(404);
    expect(await organizationExists(owner)).toBe(true);
  });

  it('schedules the deletion with the mailed token, and an owner cancels it', async () => {
    const owner = await signUp(ctx, 'closing-owner');

    await send('post', owner).expect(202);
    expect((await send('get', owner).expect(200)).body).toEqual({ deleteAfter: null });

    const token = await mailedToken(ctx, owner.email, EMAIL_TEMPLATES.ORGANIZATION_DELETION);
    const confirmed = await send('post', owner, '/confirm').send({ token }).expect(200);
    const wait = Date.parse(confirmed.body.deleteAfter) - Date.now();
    expect(wait).toBeGreaterThan(7 * DAY_MS - 60_000);
    expect(wait).toBeLessThanOrEqual(7 * DAY_MS);
    expect((await send('get', owner).expect(200)).body).toEqual(confirmed.body);
    expect((await send('post', owner).expect(409)).body).toMatchObject({
      code: 'organization_deletion_scheduled',
    });

    await send('delete', owner).expect(204);
    await send('delete', owner).expect(204);
    expect((await send('get', owner).expect(200)).body).toEqual({ deleteAfter: null });
    const reused = await send('post', owner, '/confirm').send({ token }).expect(422);
    expect(reused.body).toMatchObject({ code: 'organization_deletion_token_invalid' });
    expect(JSON.stringify(reused.body)).not.toContain(token);
    expect(await organizationExists(owner)).toBe(true);
  });

  it('refuses a member who cannot delete the organization, also with a token', async () => {
    const owner = await signUp(ctx, 'guarded-owner');
    const admin = await signUp(ctx, 'guarded-admin');
    await join(ctx, owner, admin, SYSTEM_ROLES.ADMIN);
    await send('post', owner).expect(202);
    const token = await mailedToken(ctx, owner.email, EMAIL_TEMPLATES.ORGANIZATION_DELETION);

    await send('post', admin).expect(403);
    await send('post', admin, '/confirm').send({ token }).expect(403);
    await send('delete', admin).expect(403);
    expect((await send('get', admin).expect(200)).body).toEqual({ deleteAfter: null });
  });

  it('refuses an owner without a verified address and sends no mail', async () => {
    const owner = await signUp(ctx, 'unverified-owner');
    await ctx.prisma.db.orm.public.User.where({ id: owner.userId }).updateFirst({
      emailVerified: false,
    });

    const res = await send('post', owner).expect(403);

    expect(res.body).toMatchObject({ code: 'email_not_verified' });
    await expect(
      mailedToken(ctx, owner.email, EMAIL_TEMPLATES.ORGANIZATION_DELETION),
    ).rejects.toThrow();
  });

  it('mails the link in the language of the request with an escaped name', async () => {
    const owner = await signUp(ctx, 'localized-owner');
    await ctx.prisma.db.orm.public.Organization.where({ id: owner.organizationId }).updateFirst({
      name: '<b>Acme</b>',
    });

    await send('post', owner).set('Accept-Language', 'vi-VN').expect(202);

    const [mail] = await mailsTo(ctx, owner.email, EMAIL_TEMPLATES.ORGANIZATION_DELETION);
    const token = await mailedToken(ctx, owner.email, EMAIL_TEMPLATES.ORGANIZATION_DELETION);
    expect(mail?.body).toContain('/delete-organization?token=');
    expect(mail?.body).toContain('xóa tổ chức &lt;b&gt;Acme&lt;/b&gt;');
    expect(mail?.body).toContain('sau 7 ngày');
    expect(mail?.body).not.toContain('<b>');
    expect(JSON.stringify(redactSecretEmailBody(mail))).not.toContain(token);
  });

  it('answers an error when the mail cannot be queued', async () => {
    const owner = await signUp(ctx, 'unqueued-owner');
    vi.spyOn(Queue.prototype, 'add').mockRejectedValueOnce(new Error('queue down'));

    const res = await send('post', owner).expect(503);

    expect(res.body).toMatchObject({ code: 'service_unavailable' });
    await send('post', owner).expect(202);
  });
});
