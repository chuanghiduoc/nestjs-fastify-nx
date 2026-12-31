import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import {
  EMAIL_TEMPLATES,
  PERMISSIONS,
  SYSTEM_ROLES,
  type EmailTemplate,
} from '@nestjs-fastify-nx/shared';
import { createTestApp, type TestAppContext } from '../test-app';
import { mailedToken, mailsTo, signUp, uniqueEmail } from './security-helpers';

describe('An account whose email address is not verified', () => {
  let ctx: TestAppContext;

  beforeAll(async () => {
    ctx = await createTestApp();
  }, 120_000);

  beforeEach(async () => {
    await ctx.cleaner.truncateAll();
  });

  async function refusal(path: string, body: Record<string, unknown>) {
    const account = await signUp(ctx, 'unverified');
    await ctx.prisma.db.orm.public.User.where({ id: account.userId }).updateFirst({
      emailVerified: false,
    });
    const res = await request(ctx.app.getHttpServer())
      .post(path)
      .set('Cookie', account.cookie)
      .send(body);
    return { status: res.status, code: res.body.code as unknown };
  }

  async function mailCount(to: string, templates: readonly EmailTemplate[]): Promise<number> {
    const mails = await Promise.all(templates.map((template) => mailsTo(ctx, to, template)));
    return mails.flat().length;
  }

  it('verifies its address only with its own session, and a refusal keeps the link', async () => {
    const account = await signUp(ctx, 'link-owner');
    const other = await signUp(ctx, 'link-stranger');
    const users = ctx.prisma.db.orm.public.User.where({ id: account.userId });
    await users.updateFirst({ emailVerified: false });
    const token = await mailedToken(ctx, account.email, EMAIL_TEMPLATES.EMAIL_VERIFICATION);
    const open = (cookie = '') =>
      request(ctx.app.getHttpServer())
        .get('/api/auth/verify-email')
        .query({ token })
        .set('Cookie', cookie);

    const signedOut = await open();
    expect(signedOut.status).toBe(401);
    expect(signedOut.body.code).toBe('UNAUTHORIZED');
    const stranger = await open(other.cookie);
    expect(stranger.status).toBe(401);
    expect(stranger.body.code).toBe('INVALID_USER');
    expect((await users.firstOrThrow()).emailVerified).toBe(false);

    await open(account.cookie).expect(200);
    expect((await users.firstOrThrow()).emailVerified).toBe(true);
    await open(account.cookie).expect(200);
  });

  it('cannot send an invitation', async () => {
    const email = uniqueEmail('recipient');

    expect(
      await refusal('/api/auth/organization/invite-member', { email, role: SYSTEM_ROLES.MEMBER }),
    ).toEqual({ status: 403, code: 'email_not_verified' });
    expect(await mailCount(email, [EMAIL_TEMPLATES.ORGANIZATION_INVITATION])).toBe(0);
  });

  it('cannot move to another address', async () => {
    const newEmail = uniqueEmail('stranger');

    expect(await refusal('/api/auth/change-email', { newEmail })).toEqual({
      status: 403,
      code: 'email_not_verified',
    });
    expect(
      await mailCount(newEmail, [
        EMAIL_TEMPLATES.EMAIL_VERIFICATION,
        EMAIL_TEMPLATES.EMAIL_CHANGE_CONFIRMATION,
      ]),
    ).toBe(0);
  });

  it('cannot issue an API key', async () => {
    const body = { name: 'Left behind', scopes: [PERMISSIONS.FEATURE_FLAG_READ] };

    expect(await refusal('/api/v1/api-keys', body)).toEqual({
      status: 403,
      code: 'email_not_verified',
    });
    expect(
      (await ctx.prisma.db.orm.public.ApiKey.aggregate((rows) => ({ total: rows.count() }))).total,
    ).toBe(0);
  });
});
