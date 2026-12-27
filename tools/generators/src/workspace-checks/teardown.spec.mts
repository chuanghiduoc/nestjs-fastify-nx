import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';

const SCRIPT = resolve(import.meta.dirname, '../../../../scripts/teardown.sh');
const PROJECT = 'teardown-fixture';

const FAKE_DOCKER = `#!/bin/sh
echo "docker $*" >> "$FAKE_DOCKER_LOG"
case "$1 $2" in
  "volume ls")
    case "$*" in
      *"name="*) if [ -n "$PROD_UPLOAD_VOLUME" ]; then echo "$PROD_UPLOAD_VOLUME"; fi ;;
      *"label=com.docker.compose.project="*) echo "$LABELLED_VOLUMES" ;;
    esac
    ;;
  "volume rm")
    [ "$3" != "$BUSY_VOLUME" ] || { echo "Error: remove $3: volume is in use" >&2; exit 1; }
    ;;
esac
exit $?
`;

interface Volumes {
  readonly productionUpload?: string;
  readonly labelled?: readonly string[];
  readonly busyVolume?: string;
}

interface Run {
  readonly status: number;
  readonly calls: string[];
  readonly output: string;
}

function teardown(options: readonly string[], volumes: Volumes = {}): Run {
  const folder = mkdtempSync(join(tmpdir(), 'teardown-spec-'));
  const log = join(folder, 'docker.log');
  try {
    writeFileSync(log, '');
    writeFileSync(join(folder, 'docker'), FAKE_DOCKER, { mode: 0o755 });
    const result = spawnSync('bash', [SCRIPT, ...options], {
      encoding: 'utf8',
      env: {
        PATH: `${folder}${delimiter}${process.env['PATH']}`,
        COMPOSE_PROJECT_NAME: PROJECT,
        FAKE_DOCKER_LOG: log,
        PROD_UPLOAD_VOLUME: volumes.productionUpload ?? '',
        LABELLED_VOLUMES: (volumes.labelled ?? []).join('\n'),
        BUSY_VOLUME: volumes.busyVolume ?? '',
      },
    });
    return {
      status: result.status ?? -1,
      calls: readFileSync(log, 'utf8').split('\n').filter(Boolean),
      output: `${result.stdout}${result.stderr}`,
    };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

describe.skipIf(process.platform === 'win32')('teardown.sh', () => {
  it('removes the volumes of a project that has only a dev stack', () => {
    const run = teardown([]);

    expect(run.status).toBe(0);
    expect(run.calls.slice(-2)).toEqual([
      expect.stringMatching(/ compose .* down --remove-orphans -v$/),
      `docker volume rm -f ${PROJECT}_local_storage`,
    ]);
  });

  it('keeps the volumes when a production volume is left and no production container is', () => {
    const run = teardown([], { productionUpload: `${PROJECT}_upload_spool` });

    expect(run.status).toBe(1);
    expect(run.calls.filter((call) => / down /.test(call))).toEqual([]);
  });

  it('removes every volume of the project when the production data is deleted for good', () => {
    const run = teardown(['--prod', '--delete-volumes'], {
      labelled: [`${PROJECT}_postgres_data`, `${PROJECT}_local_storage`],
    });

    expect(run.status).toBe(0);
    expect(run.calls.filter((call) => call.startsWith('docker volume rm '))).toEqual([
      `docker volume rm ${PROJECT}_postgres_data`,
      `docker volume rm ${PROJECT}_local_storage`,
    ]);
  });

  it('stops with a failure when a volume of the production data cannot be removed', () => {
    const run = teardown(['--prod', '--delete-volumes'], {
      labelled: [`${PROJECT}_postgres_data`, `${PROJECT}_local_storage`],
      busyVolume: `${PROJECT}_postgres_data`,
    });

    expect(run.status).not.toBe(0);
    expect(run.output).not.toContain('Stack stopped and cleaned up.');
  });

  it('removes no volume when the production stack is only stopped', () => {
    const run = teardown(['--prod'], {
      labelled: [`${PROJECT}_postgres_data`, `${PROJECT}_local_storage`],
    });

    expect(run.status).toBe(0);
    expect(run.calls.filter((call) => call.startsWith('docker volume rm'))).toEqual([]);
  });
});
