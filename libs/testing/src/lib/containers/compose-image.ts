import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { resolveWorkspaceRoot } from '../helpers/deploy-test-migrations';

const COMPOSE_FILE = join('docker', 'compose.yml');

export function imageOfService(composeYaml: string, service: string): string {
  const lines = composeYaml.split(/\r?\n/);
  const start = lines.indexOf(`  ${service}:`);
  if (start === -1) throw new Error(`Service "${service}" not found in ${COMPOSE_FILE}`);
  for (const line of lines.slice(start + 1)) {
    if (/^ {0,2}\S/.test(line)) break;
    const match = /^ {4}image:\s*(\S+)\s*$/.exec(line);
    if (match) return match[1];
  }
  throw new Error(`Service "${service}" in ${COMPOSE_FILE} has no image`);
}

export function composeServiceImage(service: string): string {
  const composeYaml = readFileSync(join(resolveWorkspaceRoot(), COMPOSE_FILE), 'utf8');
  return imageOfService(composeYaml, service);
}
