import { createServer, type Server, type Socket } from 'node:net';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DatabaseVacuumService } from './database-vacuum.service';

const QUERY_MESSAGE = 'Q';

function message(type: string, body: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeInt32BE(body.length + length.length);
  return Buffer.concat([Buffer.from(type), length, body]);
}

const AUTHENTICATED = message('R', Buffer.alloc(4));
const READY = message('Z', Buffer.from('I'));
const SET_COMPLETE = message('C', Buffer.from('SET\0'));

function answer(socket: Socket, request: string): void {
  if (!request.startsWith(QUERY_MESSAGE)) {
    socket.write(Buffer.concat([AUTHENTICATED, READY]));
    return;
  }
  if (request.includes('VACUUM')) {
    socket.destroy();
    return;
  }
  socket.write(Buffer.concat([SET_COMPLETE, READY]));
}

describe('DatabaseVacuumService when the server drops the connection', () => {
  const uncaught = vi.fn();
  let server: Server;

  beforeEach(async () => {
    server = createServer((socket) => {
      socket.on('error', () => undefined);
      socket.on('data', (chunk) => answer(socket, chunk.toString()));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as { port: number };
    vi.stubEnv('DB_PASSWORD_FILE', '');
    vi.stubEnv('DATABASE_DIRECT_URL', `postgresql://scheduler@127.0.0.1:${port}/app`);
    process.on('uncaughtException', uncaught);
  });

  afterEach(async () => {
    process.off('uncaughtException', uncaught);
    vi.unstubAllEnvs();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('rejects the job and raises no uncaught error', async () => {
    const service = new DatabaseVacuumService();
    const logged = vi.spyOn(service['logger'], 'error').mockImplementation(() => undefined);

    await expect(service.vacuum()).rejects.toThrow('Connection terminated unexpectedly');
    await nextTurn();

    expect(uncaught).not.toHaveBeenCalled();
    expect(logged).toHaveBeenCalledExactlyOnceWith(
      { err: expect.any(Error) },
      'VACUUM connection failed',
    );
  });
});
