import { existsSync, readFileSync } from 'node:fs';

export function boundedIntEnv(
  name: string,
  { fallback, min, max }: { fallback: number; min: number; max: number },
  env: NodeJS.ProcessEnv = process.env,
): number {
  const value = Number(env[name]);
  return Number.isInteger(value) && value >= min && value <= max ? value : fallback;
}

export function injectDatabasePassword(
  url: string | undefined,
  passwordFile: string | undefined,
): string | undefined {
  if (!url || !passwordFile || !existsSync(passwordFile)) return url;

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return url;
  }
  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') return url;
  if (parsed.password !== '' || parsed.username === '') return url;

  const password = readFileSync(passwordFile, 'utf8').trim();
  if (!password) return url;

  parsed.password = encodeURIComponent(password);
  return parsed.toString();
}

export function isRetryableDeployError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|timed out|timeout expired|lock timeout|Connection terminated|is starting up/i.test(
    message,
  );
}

interface RetriedCommand {
  readonly command: string;
  readonly label: string;
  readonly run: (command: string, label: string) => void;
  readonly log?: (message: string) => void;
}

interface RetryPolicy {
  readonly attempts: number;
  readonly delayMs: number;
  readonly isRetryable?: (error: unknown) => boolean;
}

export async function runWithRetry(
  { command, label, run, log }: RetriedCommand,
  { attempts, delayMs, isRetryable = () => true }: RetryPolicy,
): Promise<void> {
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      run(command, attempt === 1 ? label : `${label} (attempt ${attempt})`);
      return;
    } catch (err) {
      if (attempt === attempts || !isRetryable(err)) throw err;
      log?.(`${label} attempt ${attempt} failed — retrying in ${delayMs}ms`);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}
