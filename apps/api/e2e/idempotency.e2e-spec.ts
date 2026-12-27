import { all } from '@prisma/orm-postgres/orm-client';
import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import request from 'supertest';
import { PERMISSIONS } from '@nestjs-fastify-nx/shared';
import {
  createTestApp,
  cookieHeaderFromSetCookies,
  resetRateLimitBudget,
  seedE2eStorageObject,
  type TestAppContext,
} from './test-app';

// Exercises the Fastify idempotency plugin end-to-end against real Redis (Testcontainers) and a
// real authenticated endpoint. A second run of the role creation would answer 409, so an identical
// 201 proves that the second request replayed the first rather than re-running the handler.
const PNG_HEADER = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const ROLES_PATH = '/api/v1/organizations/current/roles';

function roleNamed(role: string) {
  return { role, permissions: [PERMISSIONS.FEATURE_FLAG_READ] };
}

describe('Idempotency E2E', () => {
  let ctx: TestAppContext;
  let cookie: string;

  beforeAll(async () => {
    ctx = await createTestApp();
  }, 60_000);

  beforeEach(async () => {
    await ctx.cleaner.truncateAll();
    await resetRateLimitBudget();
    const email = `idem-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`;
    const signUp = await request(ctx.app.getHttpServer())
      .post('/api/auth/sign-up/email')
      .send({ email, password: 'password1234', name: 'Idem' });
    cookie = cookieHeaderFromSetCookies(signUp.headers['set-cookie']);
  });

  function freshKey(): string {
    return `idem-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  }

  it('replays the first response for a repeated Idempotency-Key', async () => {
    const key = freshKey();

    const first = await request(ctx.app.getHttpServer())
      .post(ROLES_PATH)
      .set('Cookie', cookie)
      .set('Idempotency-Key', key)
      .send(roleNamed('auditor'))
      .expect(201);

    const second = await request(ctx.app.getHttpServer())
      .post(ROLES_PATH)
      .set('Cookie', cookie)
      .set('Idempotency-Key', key)
      .send(roleNamed('auditor'))
      .expect(201);

    expect(first.headers['idempotent-replayed']).toBeUndefined();
    expect(second.headers['idempotent-replayed']).toBe('true');
    expect(second.body).toEqual(first.body);
  });

  it('returns 422 idempotency_key_mismatch when the key is reused with a different body', async () => {
    const key = freshKey();

    await request(ctx.app.getHttpServer())
      .post(ROLES_PATH)
      .set('Cookie', cookie)
      .set('Idempotency-Key', key)
      .send(roleNamed('auditor'))
      .expect(201);

    const res = await request(ctx.app.getHttpServer())
      .post(ROLES_PATH)
      .set('Cookie', cookie)
      .set('Idempotency-Key', key)
      .send(roleNamed('reviewer'))
      .expect(422);

    expect(res.headers['content-type']).toMatch(/application\/problem\+json/);
    expect(res.body.code).toBe('idempotency_key_mismatch');
  });

  it('issues a fresh presigned policy for a repeated Idempotency-Key', async () => {
    const key = freshKey();
    const presign = () =>
      request(ctx.app.getHttpServer())
        .post('/api/v1/upload/presign')
        .set('Cookie', cookie)
        .set('Idempotency-Key', key)
        .send({ contentType: 'image/png' })
        .expect(201);

    const first = await presign();
    const second = await presign();

    expect(second.headers['idempotent-replayed']).toBeUndefined();
    expect(second.body.key).not.toBe(first.body.key);
  });

  it('confirms the same upload again for a repeated Idempotency-Key instead of a replay', async () => {
    const presign = await request(ctx.app.getHttpServer())
      .post('/api/v1/upload/presign')
      .set('Cookie', cookie)
      .send({ contentType: 'image/png' })
      .expect(201);
    seedE2eStorageObject(presign.body.key, PNG_HEADER, 'image/png');
    const key = freshKey();
    const confirm = () =>
      request(ctx.app.getHttpServer())
        .post('/api/v1/upload/confirm')
        .set('Cookie', cookie)
        .set('Idempotency-Key', key)
        .send({ key: presign.body.key })
        .expect(200);

    const first = await confirm();
    const second = await confirm();

    expect(second.headers['idempotent-replayed']).toBeUndefined();
    expect(second.body.id).toBe(first.body.id);
  });

  it('replays a multipart upload without a signed URL that could have expired', async () => {
    const key = freshKey();
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const upload = () =>
      request(ctx.app.getHttpServer())
        .post('/api/v1/upload')
        .set('Cookie', cookie)
        .set('Idempotency-Key', key)
        .attach('file', png, { filename: 'a.png', contentType: 'image/png' });

    const first = await upload().expect(201);
    const second = await upload().expect(201);

    expect(second.headers['idempotent-replayed']).toBe('true');
    expect(second.body).toEqual(first.body);
    expect(first.body.status).toBe('READY');
    expect(first.body.url).toBeUndefined();
    expect(
      (await ctx.prisma.db.orm.public.StoredFile.aggregate((rows) => ({ total: rows.count() })))
        .total,
    ).toBe(1);
  });

  it('does not engage without an Idempotency-Key header', async () => {
    const first = await request(ctx.app.getHttpServer())
      .post('/api/v1/upload/presign')
      .set('Cookie', cookie)
      .send({ contentType: 'image/png' })
      .expect(201);

    const second = await request(ctx.app.getHttpServer())
      .post('/api/v1/upload/presign')
      .set('Cookie', cookie)
      .send({ contentType: 'image/png' })
      .expect(201);

    expect(first.headers['idempotent-replayed']).toBeUndefined();
    expect(second.headers['idempotent-replayed']).toBeUndefined();
    expect(second.body.key).not.toBe(first.body.key);
  });

  it.each(['/api/v1/api-keys', '/api/v1/api-keys/'])(
    'never replays the one-shot API key returned by POST %s',
    async (url) => {
      await ctx.prisma.db.orm.public.User.where(all()).updateAndCount({ emailVerified: true });
      const key = freshKey();
      const body = { name: 'CI bot', scopes: [PERMISSIONS.FEATURE_FLAG_READ] };

      const first = await request(ctx.app.getHttpServer())
        .post(url)
        .set('Cookie', cookie)
        .set('Idempotency-Key', key)
        .send(body)
        .expect(201);

      const second = await request(ctx.app.getHttpServer())
        .post(url)
        .set('Cookie', cookie)
        .set('Idempotency-Key', key)
        .send(body)
        .expect(409);

      expect(first.body.key.startsWith('sk_')).toBe(true);
      expect(second.headers['idempotent-replayed']).toBeUndefined();
      expect(JSON.stringify(second.body)).not.toContain(first.body.key);
    },
  );

  it('does not read files on a route that takes none', async () => {
    await request(ctx.app.getHttpServer())
      .post('/api/v1/notifications/read-all')
      .set('Cookie', cookie)
      .set('Idempotency-Key', freshKey())
      .attach('file', Buffer.from('text'), { filename: 'a.txt', contentType: 'text/plain' })
      .expect(200);
  });
});
