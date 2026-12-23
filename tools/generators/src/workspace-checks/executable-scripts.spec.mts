import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '../../../..');
const WORKFLOWS = resolve(ROOT, '.github/workflows');
const SCRIPT_CALL = /(?:^|\s)\.\/(scripts\/[\w/.-]+\.sh)/gm;

const scriptsStartedByCi = [
  ...new Set(
    readdirSync(WORKFLOWS).flatMap((file) =>
      [...readFileSync(resolve(WORKFLOWS, file), 'utf8').matchAll(SCRIPT_CALL)].map(
        ([, path]) => path,
      ),
    ),
  ),
].sort();

function committedMode(path: string): string {
  return execFileSync('git', ['ls-files', '-s', '--', path], {
    cwd: ROOT,
    encoding: 'utf8',
  }).slice(0, 6);
}

describe('scripts that a workflow starts by path', () => {
  it('finds the call sites', () => {
    expect(scriptsStartedByCi.length).toBeGreaterThan(0);
  });

  it.each(scriptsStartedByCi)('%s is committed as an executable file', (path) => {
    expect(committedMode(path)).toBe('100755');
  });
});
