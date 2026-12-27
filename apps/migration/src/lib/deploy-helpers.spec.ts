import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  boundedIntEnv,
  injectDatabasePassword,
  isRetryableDeployError,
  runWithRetry,
} from './deploy-helpers';

describe('boundedIntEnv', () => {
  const RANGE = { fallback: 5, min: 1, max: 10 };

  it('reads an in-range integer', () => {
    expect(boundedIntEnv('X', RANGE, { X: '7' })).toBe(7);
  });

  it('falls back outside the range or for non-integers', () => {
    expect(boundedIntEnv('X', RANGE, { X: '0' })).toBe(5);
    expect(boundedIntEnv('X', RANGE, { X: '11' })).toBe(5);
    expect(boundedIntEnv('X', RANGE, { X: '2.5' })).toBe(5);
    expect(boundedIntEnv('X', RANGE, {})).toBe(5);
  });
});

describe('injectDatabasePassword', () => {
  let dir: string | undefined;

  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  function passwordFile(contents: string): string {
    dir = mkdtempSync(join(tmpdir(), 'migration-password-'));
    const file = join(dir, 'password');
    writeFileSync(file, contents, 'utf8');
    return file;
  }

  it('injects a percent-containing password encoded exactly once', () => {
    const raw = ['p', '%40', 'ss'].join('');
    const file = passwordFile(raw);

    const result = injectDatabasePassword('postgresql://app:@db:5432/app', file);

    expect(result).toBe('postgresql://app:p%2540ss@db:5432/app');
  });

  it('leaves a URL with an existing password untouched', () => {
    const file = passwordFile('other');

    expect(injectDatabasePassword('postgresql://app:present@db:5432/app', file)).toBe(
      'postgresql://app:present@db:5432/app',
    );
  });

  it('ignores non-postgres URLs and missing password files', () => {
    const file = passwordFile('secret');

    expect(injectDatabasePassword('mysql://app:@db:3306/app', file)).toBe(
      'mysql://app:@db:3306/app',
    );
    expect(injectDatabasePassword('postgresql://app:@db:5432/app', 'missing-file')).toBe(
      'postgresql://app:@db:5432/app',
    );
  });

  it('returns the input unchanged when no URL is configured', () => {
    expect(injectDatabasePassword(undefined, 'whatever')).toBeUndefined();
  });
});

describe('isRetryableDeployError', () => {
  it('retries a migration that gave up waiting for a table lock', () => {
    expect(isRetryableDeployError(new Error('canceling statement due to lock timeout'))).toBe(true);
  });

  it('retries connection-class failures only', () => {
    expect(isRetryableDeployError(new Error('connect ECONNREFUSED 127.0.0.1:5432'))).toBe(true);
    expect(isRetryableDeployError(new Error('ECONNREFUSED 127.0.0.1:5432'))).toBe(true);
    expect(isRetryableDeployError(new Error('migration failed: syntax error'))).toBe(false);
  });

  it('reads the failure that a child process prints on stderr', () => {
    const script = "console.error('connect ECONNREFUSED 127.0.0.1:5432');process.exit(1)";
    const deploy = () =>
      execFileSync(process.execPath, ['-e', script], { stdio: ['inherit', 'pipe', 'pipe'] });

    expect(deploy).toThrow(expect.toSatisfy(isRetryableDeployError));
  });
});

describe('runWithRetry', () => {
  it('retries a transient failure and then succeeds', async () => {
    const run = vi.fn();
    run.mockImplementationOnce(() => {
      throw new Error('connect ECONNREFUSED 127.0.0.1:5432');
    });
    const log = vi.fn();

    await runWithRetry(
      { command: 'deploy', label: 'deploy', run, log },
      { attempts: 3, delayMs: 1, isRetryable: isRetryableDeployError },
    );

    expect(run).toHaveBeenCalledTimes(2);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('retrying'));
  });

  it('does not retry a deterministic failure', async () => {
    const run = vi.fn(() => {
      throw new Error('syntax error at or near');
    });

    await expect(
      runWithRetry(
        { command: 'deploy', label: 'deploy', run },
        { attempts: 5, delayMs: 1, isRetryable: isRetryableDeployError },
      ),
    ).rejects.toThrow('syntax error');

    expect(run).toHaveBeenCalledTimes(1);
  });

  it('rethrows the last failure after exhausting the budget', async () => {
    const run = vi.fn(() => {
      throw new Error('ECONNREFUSED');
    });

    await expect(
      runWithRetry(
        { command: 'deploy', label: 'deploy', run },
        { attempts: 2, delayMs: 1, isRetryable: isRetryableDeployError },
      ),
    ).rejects.toThrow('ECONNREFUSED');

    expect(run).toHaveBeenCalledTimes(2);
  });
});
