import { Logger } from '@nestjs/common';
import request from 'supertest';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { createTestApp, type TestAppContext } from './test-app';

let ctx: TestAppContext;

beforeAll(async () => {
  ctx = await createTestApp();
}, 60_000);

afterEach(() => {
  vi.restoreAllMocks();
});

it('writes the messages of Better Auth through the application logger, without the details', async () => {
  const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  const loggerWarn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  const loggerError = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

  await request(ctx.app.getHttpServer())
    .post('/api/auth/sign-in/email')
    .send({ email: 'nobody@example.com', password: 'password1234' })
    .expect(401);

  expect([...consoleError.mock.calls, ...consoleWarn.mock.calls]).toEqual([]);
  const logged = [...loggerWarn.mock.calls, ...loggerError.mock.calls];
  expect(logged).toHaveLength(1);
  expect(JSON.stringify(logged)).not.toContain('nobody@example.com');
});
