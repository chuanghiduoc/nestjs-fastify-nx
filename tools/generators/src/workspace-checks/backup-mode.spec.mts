import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';

const SCRIPT = resolve(import.meta.dirname, '../../../../scripts/pg-backup.sh');

describe.skipIf(process.platform === 'win32')('pg-backup.sh backup', () => {
  let folder: string;

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'audit-sup-10-'));
    writeFileSync(
      join(folder, 'docker'),
      '#!/bin/sh\ncase "$*" in *pg_dump*) echo PGDMP ;; *) cat > /dev/null ;; esac\n',
      { mode: 0o755 },
    );
  });

  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  it('keeps the dump readable for its owner only', () => {
    const backups = join(folder, 'backups');
    const { status, stderr } = spawnSync(
      'bash',
      ['-c', 'umask 022; exec bash "$0" backup "$1"', SCRIPT, backups],
      {
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: `${folder}${delimiter}${process.env['PATH']}`,
          POSTGRES_USER: 'dummy',
          POSTGRES_DB: 'dummy',
        },
      },
    );
    const [dump] = readdirSync(backups);

    expect(status, stderr).toBe(0);
    expect((statSync(join(backups, dump)).mode & 0o777).toString(8)).toBe('600');
  });
});
