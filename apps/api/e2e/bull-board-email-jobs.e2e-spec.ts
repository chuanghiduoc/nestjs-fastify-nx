import Fastify, { type FastifyInstance } from 'fastify';
import { Redis } from 'ioredis';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createBullBoardPlugin } from '../src/common/bull-board/create-bull-board-plugin';
import { createTestApp, type TestAppContext } from './test-app';

const BASE_PATH = '/api/admin/queues';
const OPERATOR = { user: 'bull-admin', password: 'bull-secret' };
const RECIPIENT = 'board-recipient@example.com';

interface BoardJob {
  name: string;
  data: { to?: string; body?: string };
}
interface BoardQueues {
  queues: { name: string; jobs: BoardJob[] }[];
}

describe('e-mail jobs in Bull Board', () => {
  let ctx: TestAppContext;
  let board: FastifyInstance;
  let redis: Redis;

  beforeAll(async () => {
    ctx = await createTestApp();
    const redisHost = process.env['REDIS_QUEUE_HOST'] ?? '';
    const redisPort = Number(process.env['REDIS_QUEUE_PORT']);
    redis = new Redis({ host: redisHost, port: redisPort, db: 4 });
    board = Fastify({ logger: false });
    await board.register(
      createBullBoardPlugin({
        ...OPERATOR,
        basePath: BASE_PATH,
        redisHost,
        redisPort,
        queuePrefix: process.env['REDIS_QUEUE_PREFIX'] ?? 'bull',
        redis,
      }),
    );
    await board.ready();
  }, 90_000);

  afterAll(async () => {
    await board?.close();
    redis?.disconnect();
  });

  it('show no usable password-reset link to an operator', async () => {
    const server = ctx.app.getHttpServer();
    await request(server)
      .post('/api/auth/sign-up/email')
      .send({ email: RECIPIENT, password: 'password1234', name: 'Board Recipient' })
      .expect(200);
    await request(server)
      .post('/api/auth/request-password-reset')
      .send({ email: RECIPIENT })
      .expect(200);

    const credentials = Buffer.from(`${OPERATOR.user}:${OPERATOR.password}`).toString('base64');
    const listing = await board.inject({
      method: 'GET',
      url: `${BASE_PATH}/api/queues?activeQueue=email-notification&status=latest&page=1&jobsPerPage=100`,
      headers: { authorization: `Basic ${credentials}` },
    });
    const job = (listing.json() as BoardQueues).queues
      .flatMap(({ jobs }) => jobs)
      .find(({ name, data }) => name === 'password-reset' && data.to === RECIPIENT);
    const link = job?.data.body?.match(/https?:\/\/[^"'\s<]*token=[^"'&\s<]+/);

    expect(job).toBeDefined();
    expect(link).toBeFalsy();
  });
});
