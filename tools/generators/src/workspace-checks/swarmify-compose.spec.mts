import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

const SCRIPT = resolve(import.meta.dirname, '../../../../scripts/security/swarmify-compose.mjs');

function swarmify(service: object): unknown {
  const output = execFileSync(process.execPath, [SCRIPT], {
    encoding: 'utf8',
    input: JSON.stringify({ services: { worker: service } }),
  });
  return JSON.parse(output).services.worker;
}

describe('swarmify-compose.mjs', () => {
  it('writes the short tmpfs key, which docker stack deploy ignores, as a mount', () => {
    const data = { type: 'volume', source: 'data', target: '/data' };

    expect(
      swarmify({ volumes: [data], tmpfs: ['/tmp:rw,noexec,nosuid,size=64m', '/run'] }),
    ).toEqual({
      volumes: [
        data,
        { type: 'tmpfs', target: '/tmp', tmpfs: { size: 64 * 1024 * 1024 } },
        { type: 'tmpfs', target: '/run' },
      ],
    });
  });

  it('refuses a tmpfs size that it cannot read', () => {
    expect(() => swarmify({ tmpfs: ['/tmp:size=half'] })).toThrow('tmpfs');
  });
});
