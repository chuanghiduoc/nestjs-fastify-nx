import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { SYSTEM_ROLES } from '@nestjs-fastify-nx/shared';
import { createTestApp, type TestAppContext } from './test-app';
import { join, signUp } from './security/security-helpers';

const FLAGS = '/api/v1/feature-flags';

describe('Feature flags E2E', () => {
  let ctx: TestAppContext;

  beforeAll(async () => {
    ctx = await createTestApp();
  }, 60_000);

  beforeEach(async () => {
    await ctx.cleaner.truncateAll();
  });

  it('lets a viewer read the flags of the organization and refuses a write', async () => {
    const server = ctx.app.getHttpServer();
    const owner = await signUp(ctx, 'flag-owner');
    const viewer = await signUp(ctx, 'flag-viewer');
    await join(ctx, owner, viewer, SYSTEM_ROLES.VIEWER);
    await request(server)
      .post(FLAGS)
      .set('Cookie', owner.cookie)
      .send({ key: 'checkout.v2', enabled: true, rolloutPercentage: 100 })
      .expect(201);

    const refused = await request(server)
      .post(FLAGS)
      .set('Cookie', viewer.cookie)
      .send({ key: 'viewer.flag', enabled: true, rolloutPercentage: 100 })
      .expect(403);
    const listed = await request(server).get(FLAGS).set('Cookie', viewer.cookie).expect(200);

    expect(refused.body.code).toBe('forbidden');
    expect(listed.body.data.map((flag: { key: string }) => flag.key)).toEqual(['checkout.v2']);
  });
});
