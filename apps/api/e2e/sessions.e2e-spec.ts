import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { cookieHeaderFromSetCookies, createTestApp, type TestAppContext } from './test-app';
import { signUp, TEST_PASSWORD, type Actor } from './security/security-helpers';

const SESSIONS = '/api/v1/sessions';

describe('Sessions E2E', () => {
  let ctx: TestAppContext;
  let laptop: Actor;

  beforeAll(async () => {
    ctx = await createTestApp();
  }, 60_000);

  beforeEach(async () => {
    await ctx.cleaner.truncateAll();
    laptop = await signUp(ctx, 'session');
  });

  async function currentSessionId(cookie: string): Promise<string | undefined> {
    const res = await request(ctx.app.getHttpServer())
      .get(SESSIONS)
      .set('Cookie', cookie)
      .expect(200);
    const sessions = res.body.data as { id: string; current: boolean }[];
    return sessions.find((session) => session.current)?.id;
  }

  it('signs out the revoked session and keeps the other one', async () => {
    const server = ctx.app.getHttpServer();
    const signIn = await request(server)
      .post('/api/auth/sign-in/email')
      .send({ email: laptop.email, password: TEST_PASSWORD })
      .expect(200);
    const phone = cookieHeaderFromSetCookies(signIn.headers['set-cookie']);
    const laptopSession = await currentSessionId(laptop.cookie);

    await request(server).delete(`${SESSIONS}/${laptopSession}`).set('Cookie', phone).expect(204);

    await request(server).get(SESSIONS).set('Cookie', laptop.cookie).expect(401);
    const remaining = await request(server).get(SESSIONS).set('Cookie', phone).expect(200);
    expect(remaining.body.data).toMatchObject([{ current: true }]);
  });

  it('answers 404 for the session of another user and keeps it signed in', async () => {
    const stranger = await signUp(ctx, 'stranger');
    const laptopSession = await currentSessionId(laptop.cookie);

    const refused = await request(ctx.app.getHttpServer())
      .delete(`${SESSIONS}/${laptopSession}`)
      .set('Cookie', stranger.cookie)
      .expect(404);

    expect(refused.body.code).toBe('session_not_found');
    expect(await currentSessionId(laptop.cookie)).toBe(laptopSession);
  });
});
