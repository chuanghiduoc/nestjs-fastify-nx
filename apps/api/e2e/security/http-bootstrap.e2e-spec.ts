import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createTestApp, type TestAppContext } from '../test-app';

describe('HTTP configuration shared with production', () => {
  let ctx: TestAppContext;

  beforeAll(async () => {
    ctx = await createTestApp();
  }, 60_000);

  it.each(['/api/v1/health/live', '/api/auth/get-session'])(
    'sends the security headers on %s',
    async (path) => {
      const { headers } = await request(ctx.app.getHttpServer()).get(path).expect(200);

      expect(headers['x-content-type-options']).toBe('nosniff');
      expect(headers['referrer-policy']).toBe('no-referrer');
      expect(headers['strict-transport-security']).toContain('includeSubDomains');
    },
  );

  it('mounts the queue dashboard behind its own credentials', async () => {
    await request(ctx.app.getHttpServer()).get('/api/admin/queues').expect(401);
  });
});
