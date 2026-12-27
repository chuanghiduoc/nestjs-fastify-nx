import { getQueueToken } from '@nestjs/bullmq';
import type { Queue } from 'bullmq';
import request from 'supertest';
import {
  QUEUE_NAMES,
  SYSTEM_ROLES,
  type EmailNotificationPayload,
  type EmailTemplate,
} from '@nestjs-fastify-nx/shared';
import { cookieHeaderFromSetCookies, resetRateLimitBudget, type TestAppContext } from '../test-app';

export const TEST_PASSWORD = 'password1234';

export interface Actor {
  email: string;
  userId: string;
  cookie: string;
  organizationId: string;
}

export function uniqueEmail(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`;
}

export async function mailsTo(
  ctx: TestAppContext,
  to: string,
  templateId: EmailTemplate,
): Promise<EmailNotificationPayload[]> {
  const queue = ctx.app.get<Queue<EmailNotificationPayload>>(
    getQueueToken(QUEUE_NAMES.EMAIL_NOTIFICATION),
    { strict: false },
  );
  const jobs = await queue.getJobs(['waiting', 'prioritized', 'delayed', 'active', 'completed']);
  return jobs
    .map(({ data }) => data)
    .filter((mail) => mail.to === to && mail.templateId === templateId);
}

export async function mailedToken(
  ctx: TestAppContext,
  to: string,
  templateId: EmailTemplate,
): Promise<string> {
  const [mail] = await mailsTo(ctx, to, templateId);
  const token = /token=([^"&<\s]+)/.exec(mail?.body ?? '')?.[1];
  if (!token) throw new Error(`no ${templateId} mail for ${to}`);
  return decodeURIComponent(token);
}

function mergeCookies(current: string, setCookie: string | string[] | undefined): string {
  const jar = new Map<string, string>();
  const pairs = [...current.split('; '), ...cookieHeaderFromSetCookies(setCookie).split('; ')];
  for (const pair of pairs.filter(Boolean)) {
    const index = pair.indexOf('=');
    jar.set(pair.slice(0, index), pair.slice(index + 1));
  }
  return [...jar.entries()].map(([name, value]) => `${name}=${value}`).join('; ');
}

export function signedSessionToken(cookie: string): string {
  const pair = cookie.split('; ').find((entry) => entry.includes('session_token='));
  if (!pair) throw new Error('session cookie missing');
  return decodeURIComponent(pair.slice(pair.indexOf('=') + 1));
}

export async function signUp(ctx: TestAppContext, prefix: string): Promise<Actor> {
  await resetRateLimitBudget();
  const email = uniqueEmail(prefix);
  const res = await request(ctx.app.getHttpServer())
    .post('/api/auth/sign-up/email')
    .send({ email, password: TEST_PASSWORD, name: prefix });
  if (res.status !== 200) throw new Error(`sign-up failed: ${res.status}`);
  const userId = res.body.user.id as string;
  await ctx.prisma.db.orm.public.User.where({ id: userId }).updateFirst({ emailVerified: true });
  const membership = await ctx.prisma.db.orm.public.Member.where({ userId }).firstOrThrow();
  return {
    email,
    userId,
    cookie: cookieHeaderFromSetCookies(res.headers['set-cookie']),
    organizationId: membership.organizationId,
  };
}

export async function invite(
  ctx: TestAppContext,
  inviter: Actor,
  organizationId: string,
  email: string,
  role: string,
): Promise<string> {
  const res = await request(ctx.app.getHttpServer())
    .post('/api/auth/organization/invite-member')
    .set('Cookie', inviter.cookie)
    .send({ organizationId, email, role });
  if (res.status !== 200) throw new Error(`invite failed: ${res.status}`);
  return res.body.id as string;
}

export async function acceptInvitation(
  ctx: TestAppContext,
  invitee: Actor,
  invitationId: string,
): Promise<number> {
  const res = await request(ctx.app.getHttpServer())
    .post('/api/auth/organization/accept-invitation')
    .set('Cookie', invitee.cookie)
    .send({ invitationId });
  invitee.cookie = mergeCookies(invitee.cookie, res.headers['set-cookie']);
  return res.status;
}

export async function join(
  ctx: TestAppContext,
  owner: Actor,
  invitee: Actor,
  role: string,
): Promise<string> {
  const invitationId = await invite(ctx, owner, owner.organizationId, invitee.email, role);
  const status = await acceptInvitation(ctx, invitee, invitationId);
  if (status !== 200) throw new Error(`accept failed: ${status}`);
  const member = await ctx.prisma.db.orm.public.Member.where({
    organizationId: owner.organizationId,
    userId: invitee.userId,
  }).firstOrThrow();
  return member.id;
}

export async function ownerCount(ctx: TestAppContext, organizationId: string): Promise<number> {
  const members = await ctx.prisma.db.orm.public.Member.where({ organizationId })
    .select('role')
    .all();
  return members.filter((member) =>
    member.role
      .split(',')
      .map((role) => role.trim())
      .includes(SYSTEM_ROLES.OWNER),
  ).length;
}
