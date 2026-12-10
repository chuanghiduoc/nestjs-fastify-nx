import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import request from 'supertest';
import { createTestApp, type TestAppContext } from '../test-app';
import { signUp, signedSessionToken } from './security-helpers';

describe('Auth surface hardening', () => {
  let ctx: TestAppContext;

  beforeAll(async () => {
    ctx = await createTestApp();
  }, 120_000);

  beforeEach(async () => {
    await ctx.cleaner.truncateAll();
  });

  async function banned(prefix: string) {
    const user = await signUp(ctx, prefix);
    await ctx.prisma.db.user.update({ where: { id: user.userId }, data: { status: 'BANNED' } });
    return user;
  }

  it('rejects a banned user on Better Auth routes when the session arrives as a cookie', async () => {
    const user = await banned('banned-cookie');

    const res = await request(ctx.app.getHttpServer())
      .get('/api/auth/organization/list')
      .set('Cookie', user.cookie);

    expect(res.status).toBe(403);
  });

  it('rejects a banned user on Better Auth routes when the session arrives as a bearer token', async () => {
    const user = await banned('banned-bearer');

    const res = await request(ctx.app.getHttpServer())
      .get('/api/auth/organization/list')
      .set('Authorization', `Bearer ${signedSessionToken(user.cookie)}`);

    expect(res.status).toBe(403);
  });

  it('keeps session tokens out of the Better Auth session listing', async () => {
    const user = await signUp(ctx, 'listing');
    const rawToken = signedSessionToken(user.cookie).split('.')[0];

    const res = await request(ctx.app.getHttpServer())
      .get('/api/auth/list-sessions')
      .set('Cookie', user.cookie);

    expect(res.status).toBe(404);
    expect(JSON.stringify(res.body)).not.toContain(rawToken);
  });

  it('accepts an active user whose session arrives as a bearer token', async () => {
    const user = await signUp(ctx, 'active-bearer');

    const res = await request(ctx.app.getHttpServer())
      .get('/api/auth/organization/list')
      .set('Authorization', `Bearer ${signedSessionToken(user.cookie)}`);

    expect(res.status).toBe(200);
  });

  it('rejects a banned user whose bearer token is the unsigned session token', async () => {
    const user = await banned('banned-raw-bearer');
    const [rawToken] = signedSessionToken(user.cookie).split('.');

    const res = await request(ctx.app.getHttpServer())
      .get('/api/auth/organization/list')
      .set('Authorization', `Bearer ${rawToken}`);

    expect(res.status).toBe(403);
  });

  it('rejects a banned bearer token even when an active session cookie accompanies it', async () => {
    const active = await signUp(ctx, 'active-cookie');
    const user = await banned('banned-mixed');

    const res = await request(ctx.app.getHttpServer())
      .get('/api/auth/organization/list')
      .set('Cookie', active.cookie)
      .set('Authorization', `Bearer ${signedSessionToken(user.cookie)}`);

    expect(res.status).toBe(403);
  });
});
