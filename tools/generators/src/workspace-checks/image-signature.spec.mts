import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const SCRIPT_TIMEOUT_MS = 30_000;
const ROOT = resolve(import.meta.dirname, '../../../..');
const read = (path: string) => readFileSync(resolve(ROOT, path), 'utf8');
const DIGEST = `sha256:${'a'.repeat(64)}`;

function firstGroup(source: string, pattern: RegExp): string | undefined {
  return pattern.exec(source)?.[1];
}

describe('release signature', { timeout: SCRIPT_TIMEOUT_MS }, () => {
  const releaseWorkflow = read('.github/workflows/release.yml');
  const signScript = read('scripts/security/sign-images.sh');

  it('is made and verified with the same Cosign release', () => {
    const signedWith = firstGroup(releaseWorkflow, /cosign-release:\s*'?(v[\d.]+)'?/);
    const verifiedWith = firstGroup(signScript, /COSIGN_VERSION:-(v[\d.]+)/);

    expect(signedWith).toBeDefined();
    expect(verifiedWith).toBe(signedWith);
  });

  it('is verified in docs/security.md with a tag and an identity that the release path produces', () => {
    const guide = read('docs/security.md');
    const command = /COSIGN_IDENTITY="[^"]+"[\s\S]*?sign-images\.sh verify/.exec(guide)?.[0];

    expect(firstGroup(command ?? '', /IMAGE_TAG="([^"]+)"/)).toMatch(/^\d+\.\d+\.\d+$/);
    expect(firstGroup(command ?? '', /release\.yml@([^"]+)"/)).toBe('refs/heads/main');
  });
});

describe('gen-env.sh --check', { timeout: SCRIPT_TIMEOUT_MS }, () => {
  let folder: string;

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'audit-sup-03-'));
    for (const path of ['.env.example', 'scripts/gen-env.sh', 'scripts/security/_lib.sh']) {
      cpSync(resolve(ROOT, path), join(folder, path), { recursive: true });
    }
    genEnv('--prod');
    for (const file of ['.env.api', '.env.worker']) {
      const path = join(folder, file);
      const withSender = readFileSync(path, 'utf8').replace(
        /^MAIL_DEFAULT_EMAIL=.*$/m,
        'MAIL_DEFAULT_EMAIL=ops@corp.test',
      );
      writeFileSync(path, withSender);
    }
  }, SCRIPT_TIMEOUT_MS);

  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  function genEnv(flag: string) {
    return spawnSync('bash', [join(folder, 'scripts/gen-env.sh'), flag], { encoding: 'utf8' });
  }

  function checkWithImages(app: string, migration: string) {
    const path = join(folder, '.env');
    const env = readFileSync(path, 'utf8')
      .replace(/^APP_IMAGE=.*$/m, `APP_IMAGE=${app}`)
      .replace(/^MIGRATION_IMAGE=.*$/m, `MIGRATION_IMAGE=${migration}`);
    writeFileSync(path, env);
    return genEnv('--check').status;
  }

  it('accepts images that are pinned to a digest', () => {
    expect(checkWithImages(`ghcr.io/acme/app@${DIGEST}`, `ghcr.io/acme/migration@${DIGEST}`)).toBe(
      0,
    );
  });

  it.each([
    ['a missing reference', '', ''],
    ['a mutable tag', 'ghcr.io/acme/app:latest', 'ghcr.io/acme/migration:latest'],
  ])('refuses %s', (_case, app, migration) => {
    expect(checkWithImages(app, migration)).toBe(1);
  });
});
