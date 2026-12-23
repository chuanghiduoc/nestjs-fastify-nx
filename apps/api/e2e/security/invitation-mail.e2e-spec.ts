import { beforeAll, beforeEach, describe, it } from 'vitest';
import request from 'supertest';
import { SYSTEM_ROLES } from '@nestjs-fastify-nx/shared';
import { createTestApp, type TestAppContext } from '../test-app';
import { signUp, uniqueEmail } from './security-helpers';

const MAIL_BUDGET_PER_ADDRESS = Number(process.env['AUTH_RATE_LIMIT_MAX']);

describe('Invitation mail', () => {
  let ctx: TestAppContext;

  beforeAll(async () => {
    ctx = await createTestApp();
  }, 120_000);

  beforeEach(async () => {
    await ctx.cleaner.truncateAll();
  });

  it('has a limit for each address that it is sent to', async () => {
    const { cookie, organizationId } = await signUp(ctx, 'eager-sender');
    const invite = (email: string) =>
      request(ctx.app.getHttpServer())
        .post('/api/auth/organization/invite-member')
        .set('Cookie', cookie)
        .send({ organizationId, email, role: SYSTEM_ROLES.MEMBER });
    const recipient = uniqueEmail('recipient');
    for (let sent = 0; sent < MAIL_BUDGET_PER_ADDRESS; sent += 1) {
      await invite(recipient).expect(200);
    }

    await invite(recipient).expect(429);
    await invite(uniqueEmail('another')).expect(200);
  });
});
