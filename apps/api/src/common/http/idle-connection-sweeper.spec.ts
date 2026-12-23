import { Agent, request as httpRequest, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { Controller, Post } from '@nestjs/common';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { IdleConnectionSweeper } from './idle-connection-sweeper';

@Controller()
class EchoController {
  @Post()
  accept(): { accepted: boolean } {
    return { accepted: true };
  }
}

const BODY = JSON.stringify({ role: 'auditor' });
let app: NestFastifyApplication;
let server: Server;

beforeEach(async () => {
  const moduleRef = await Test.createTestingModule({
    controllers: [EchoController],
    providers: [IdleConnectionSweeper],
  }).compile();
  app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
  await app.listen(0, '127.0.0.1');
  server = app.getHttpServer() as Server;
});

afterEach(() => server.closeAllConnections());

it('stops after the answer, although the client keeps its connection open', async () => {
  const client = httpRequest({
    host: '127.0.0.1',
    port: (server.address() as AddressInfo).port,
    method: 'POST',
    agent: new Agent({ keepAlive: true }),
    headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(BODY) },
  });
  const status = new Promise<number | undefined>((resolve, reject) => {
    client.on('error', reject);
    client.on('response', (response) => {
      response.resume();
      resolve(response.statusCode);
    });
  });
  client.write(BODY.slice(0, 5));
  await sleep(300);

  const closing = app.close().then(() => 'closed');
  await sleep(300);
  client.end(BODY.slice(5));

  expect(await status).toBe(201);
  expect(await Promise.race([closing, sleep(5_000, 'still open')])).toBe('closed');
}, 15_000);
