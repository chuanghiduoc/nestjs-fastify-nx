import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
import { DOMAIN_EVENTS, PUBLISHER_DOMAIN_EVENTS } from './domain-events';

// The producers for these events are Postgres triggers, so TypeScript cannot see the contract at
// all: renaming a constant here compiles and passes every other test while the relay keeps
// receiving the old name from the database and no listener matches it.
function migrationSql(): string {
  const dir = join(__dirname, '../../../../prisma/migrations');
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => readFileSync(join(dir, entry.name, 'migration.sql'), 'utf8'))
    .join('\n');
}

describe('DOMAIN_EVENTS', () => {
  const sql = migrationSql();

  it.each(Object.entries(DOMAIN_EVENTS).filter(([, name]) => !PUBLISHER_DOMAIN_EVENTS.has(name)))(
    '%s is the name emitted by the trigger SQL',
    (_key, name) => {
      expect(sql).toContain(`'${name}'`);
    },
  );

  it('exempts every publisher-only event from the trigger contract', () => {
    expect(PUBLISHER_DOMAIN_EVENTS.size).toBeGreaterThan(0);
    for (const name of PUBLISHER_DOMAIN_EVENTS) {
      expect(Object.values(DOMAIN_EVENTS)).toContain(name);
    }
  });
});
