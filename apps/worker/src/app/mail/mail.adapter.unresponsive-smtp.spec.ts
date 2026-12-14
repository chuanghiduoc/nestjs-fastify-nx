import {
  createServer,
  Socket as ClientSocket,
  type AddressInfo,
  type Server,
  type Socket,
} from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { WorkerEnvConfig } from '../../config/env.validation';
import { MailAdapter } from './mail.adapter';

const SETUP_TIMEOUT_MS = 10_000;
const RETRY_DELAY_MS = 1_000;
const IDLE_TIMEOUT_MS = 30_000;

function config(port: number): ConfigService<WorkerEnvConfig, true> {
  const values: Record<string, unknown> = {
    MAIL_HOST: '127.0.0.1',
    MAIL_PORT: port,
    MAIL_DEFAULT_NAME: 'App',
    MAIL_DEFAULT_EMAIL: 'no-reply@example.test',
    MAIL_IGNORE_TLS: true,
    MAIL_SECURE: false,
    MAIL_REQUIRE_TLS: false,
  };
  return { get: (key: string) => values[key] } as unknown as ConfigService<WorkerEnvConfig, true>;
}

interface Connections {
  sockets: Socket[];
  closed: number;
  waiters: (() => void)[];
}

describe('MailAdapter against an SMTP server that never greets', () => {
  let server: Server;
  let connections: Connections;
  let adapter: MailAdapter;

  function until(reached: (seen: Connections) => boolean): Promise<void> {
    const seen = connections;
    if (reached(seen)) return Promise.resolve();
    return new Promise((resolve) => {
      seen.waiters.push(() => {
        if (reached(seen)) resolve();
      });
    });
  }

  async function settleSocketEvents(): Promise<void> {
    for (let turn = 0; turn < 5; turn++) {
      await new Promise((resolve) => setImmediate(resolve));
    }
  }

  beforeEach(async () => {
    const seen: Connections = { sockets: [], closed: 0, waiters: [] };
    const notify = (): void => {
      for (const check of seen.waiters) check();
    };
    connections = seen;
    server = createServer((socket) => {
      seen.sockets.push(socket);
      socket.on('error', () => undefined);
      socket.on('close', () => {
        seen.closed += 1;
        notify();
      });
      notify();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    adapter = new MailAdapter(config((server.address() as AddressInfo).port));
  });

  afterEach(async () => {
    adapter.onModuleDestroy();
    vi.useRealTimers();
    vi.restoreAllMocks();
    for (const socket of connections.sockets) socket.destroy();
    await new Promise((resolve) => server.close(resolve));
  });

  it('finishes module init at once and drops each attempt when the setup timeout elapses', async () => {
    const logged = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

    expect(adapter.onModuleInit()).toBeUndefined();

    await until((seen) => seen.sockets.length === 1);
    await settleSocketEvents();
    await vi.advanceTimersByTimeAsync(SETUP_TIMEOUT_MS - 1);
    await settleSocketEvents();
    expect(connections.closed).toBe(0);

    await vi.advanceTimersByTimeAsync(1);
    await until((seen) => seen.closed === 1);

    await vi.advanceTimersByTimeAsync(RETRY_DELAY_MS);
    await until((seen) => seen.sockets.length === 2);
    await settleSocketEvents();
    await vi.advanceTimersByTimeAsync(SETUP_TIMEOUT_MS);
    await until((seen) => seen.closed === 2);

    await vi.advanceTimersByTimeAsync(RETRY_DELAY_MS);
    await until((seen) => seen.sockets.length === 3);
    await settleSocketEvents();
    expect(logged).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(SETUP_TIMEOUT_MS);
    await until((seen) => seen.closed === 3);

    expect(logged).toHaveBeenCalledExactlyOnceWith(
      { err: expect.objectContaining({ code: 'ETIMEDOUT' }) },
      expect.stringContaining('SMTP transport verification failed'),
    );
  });

  it('fails a send when the server goes silent after its greeting', async () => {
    const clientTimeout = vi.spyOn(ClientSocket.prototype, 'setTimeout');
    adapter.onModuleInit();
    const outcome = adapter
      .send({ to: 'user@example.test', subject: 'Hi', html: '<p>Hi</p>' })
      .then(
        () => 'sent',
        (error: { code?: string }) => error.code,
      );

    await until((seen) => seen.sockets.length === 2);
    await Promise.all(
      connections.sockets.map(async (socket) => {
        const hello = new Promise((resolve) => socket.once('data', resolve));
        socket.write('220 silent.example.test ESMTP\r\n');
        await hello;
      }),
    );
    const idleClients = clientTimeout.mock.calls.flatMap(([timeout], call) =>
      timeout === IDLE_TIMEOUT_MS ? [clientTimeout.mock.contexts[call] as Socket] : [],
    );
    expect(idleClients).toHaveLength(2);
    for (const client of idleClients) client.emit('timeout');

    await expect(outcome).resolves.toBe('ETIMEDOUT');
  });

  it('fails a send when the setup timeout elapses', async () => {
    adapter.onModuleInit();
    const outcome = adapter
      .send({ to: 'user@example.test', subject: 'Hi', html: '<p>Hi</p>' })
      .then(
        () => 'sent',
        (error: { code?: string }) => error.code,
      );

    await until((seen) => seen.sockets.length === 2);
    await settleSocketEvents();
    await vi.advanceTimersByTimeAsync(SETUP_TIMEOUT_MS - 1);
    await settleSocketEvents();
    expect(connections.closed).toBe(0);

    await vi.advanceTimersByTimeAsync(1);

    await expect(outcome).resolves.toBe('ETIMEDOUT');
  });
});
