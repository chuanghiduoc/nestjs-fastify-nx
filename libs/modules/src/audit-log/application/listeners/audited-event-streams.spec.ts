import { describe, expect, it } from 'vitest';
import { DOMAIN_EVENTS } from '@nestjs-fastify-nx/shared';
import { AUDITED_EVENT_STREAMS } from './audited-event-streams';

describe('AUDITED_EVENT_STREAMS', () => {
  // An event whose name matches no stream is never delivered: listeners subscribe to the wildcard,
  // not to individual names, so a typo'd prefix silently drops the event instead of failing.
  it('routes every event name to exactly one stream wildcard', () => {
    const prefixes = Object.values(AUDITED_EVENT_STREAMS).map((stream) => stream.replace('*', ''));

    for (const name of Object.values(DOMAIN_EVENTS)) {
      const matches = prefixes.filter((prefix) => name.startsWith(prefix));
      expect(matches, `${name} must match exactly one stream`).toHaveLength(1);
    }
  });
});
