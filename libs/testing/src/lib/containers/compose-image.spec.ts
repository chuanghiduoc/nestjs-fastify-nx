import { describe, expect, it } from 'vitest';
import { composeServiceImage, imageOfService } from './compose-image';

const COMPOSE = [
  'services:',
  '  postgres:',
  '    image: postgres:19-alpine@sha256:abc',
  '    environment:',
  '      POSTGRES_DB: app',
  '  worker:',
  '    build: .',
  '  redis-cache:',
  '    image: redis:8-alpine',
].join('\n');

describe('imageOfService', () => {
  it('returns the image of the named service', () => {
    expect(imageOfService(COMPOSE, 'postgres')).toBe('postgres:19-alpine@sha256:abc');
    expect(imageOfService(COMPOSE, 'redis-cache')).toBe('redis:8-alpine');
  });

  it('does not read the image of the next service', () => {
    expect(() => imageOfService(COMPOSE, 'worker')).toThrow(/has no image/);
  });

  it('fails on an unknown service', () => {
    expect(() => imageOfService(COMPOSE, 'mysql')).toThrow(/not found/);
  });
});

describe('composeServiceImage', () => {
  it('reads a digest-pinned image from docker/compose.yml', () => {
    expect(composeServiceImage('postgres')).toMatch(/^postgres:.+@sha256:[0-9a-f]{64}$/);
  });
});
