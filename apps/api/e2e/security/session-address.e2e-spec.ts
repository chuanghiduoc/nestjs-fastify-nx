import fastify, { type FastifyInstance } from 'fastify';
import { Logger } from 'nestjs-pino';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { BETTER_AUTH_INSTANCE, type BetterAuthInstance } from '@nestjs-fastify-nx/infra/auth';
import { KnownDevices } from '../../src/common/auth-http/known-devices';
import { createBetterAuthRouteHandler } from '../../src/common/auth-http/better-auth-route-handler';
import { createTestApp, resetRateLimitBudget, type TestAppContext } from '../test-app';
import { TEST_PASSWORD, uniqueEmail } from './security-helpers';

const FORGED = '203.0.113.77';
const CLIENT = '198.51.100.9';
const LOOPBACK = '127.0.0.1';

describe('The client address of a session', () => {
  let ctx: TestAppContext;
  let behindProxy: FastifyInstance;

  beforeAll(async () => {
    ctx = await createTestApp();
    behindProxy = fastify({ trustProxy: 'loopback' });
    behindProxy.all(
      '/api/auth/*',
      createBetterAuthRouteHandler(ctx.app.get<BetterAuthInstance>(BETTER_AUTH_INSTANCE), {
        timeoutMs: 30_000,
        logger: ctx.app.get(Logger),
        settleAuthAttempt: () => Promise.resolve(),
        knownDevices: new KnownDevices('secret', false),
      }),
    );
    await behindProxy.listen({ port: 0, host: LOOPBACK });
  }, 120_000);

  afterAll(() => behindProxy.close());

  beforeEach(async () => {
    await ctx.cleaner.truncateAll();
    await resetRateLimitBudget();
  });

  async function recordedAddress(server: Parameters<typeof request>[0], forwardedFor: string) {
    const res = await request(server)
      .post('/api/auth/sign-up/email')
      .set('X-Forwarded-For', forwardedFor)
      .send({ email: uniqueEmail('address'), password: TEST_PASSWORD, name: 'Address' })
      .expect(200);
    const session = await ctx.prisma.db.orm.public.Session.where({
      userId: res.body.user.id,
    }).firstOrThrow();
    return session.ipAddress;
  }

  it('is not a value that the client chose when no proxy is trusted', async () => {
    expect(await recordedAddress(ctx.app.getHttpServer(), FORGED)).toBe(LOOPBACK);
  });

  it('is the address that the trusted proxy added', async () => {
    expect(await recordedAddress(behindProxy.server, `${FORGED}, ${CLIENT}`)).toBe(CLIENT);
  });
});
