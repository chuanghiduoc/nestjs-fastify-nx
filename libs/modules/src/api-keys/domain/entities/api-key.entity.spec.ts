import { describe, expect, it } from 'vitest';
import { DomainException } from '@nestjs-fastify-nx/core';
import { ERROR_CODES } from '@nestjs-fastify-nx/contracts';
import { PERMISSIONS, type Permission } from '@nestjs-fastify-nx/shared';
import { API_KEY_PREFIX, hashApiKey } from '../api-key-secret';
import { ApiKey } from './api-key.entity';

const ORG_ID = '019dd1a5-9235-70db-8d57-54ef90800001';
const USER_ID = '019dd1a5-9235-70db-8d57-54ef90800002';
const ISSUER_GRANT: readonly Permission[] = [
  PERMISSIONS.FEATURE_FLAG_READ,
  PERMISSIONS.FILE_READ,
  PERMISSIONS.FILE_CREATE,
  PERMISSIONS.AUDIT_LOG_READ,
];

function issue(overrides: Partial<Parameters<typeof ApiKey.issue>[0]> = {}) {
  return ApiKey.issue({
    organizationId: ORG_ID,
    name: 'CI bot',
    scopes: [PERMISSIONS.FEATURE_FLAG_READ],
    createdById: USER_ID,
    grantedToIssuer: ISSUER_GRANT,
    ...overrides,
  });
}

describe('ApiKey', () => {
  it('returns a raw key whose digest is what gets stored', () => {
    const { entity, raw } = issue();

    expect(raw.startsWith(API_KEY_PREFIX)).toBe(true);
    expect(entity.keyHash).toBe(hashApiKey(raw));
    expect(raw).not.toContain(entity.keyHash);
  });

  it('keeps a non-secret prefix that is a strict prefix of the raw key', () => {
    const { entity, raw } = issue();

    expect(raw.startsWith(entity.prefix)).toBe(true);
    expect(entity.prefix.length).toBeLessThan(raw.length);
  });

  it('rejects a scope outside the permission catalog', () => {
    expect(() => issue({ scopes: ['file:teleport'] })).toThrow(DomainException);
  });

  it('rejects an empty scope list', () => {
    expect(() => issue({ scopes: [] })).toThrow(DomainException);
  });

  // The escalation guard: a member must not be able to mint a key stronger than themselves.
  it('rejects a scope the issuer does not hold', () => {
    expect(() => issue({ scopes: [PERMISSIONS.ORGANIZATION_DELETE] })).toThrow(DomainException);
  });

  it('rejects the whole request when no route accepts one of the scopes', () => {
    expect(() => issue({ scopes: [PERMISSIONS.FEATURE_FLAG_READ, PERMISSIONS.FILE_READ] })).toThrow(
      expect.objectContaining({ code: ERROR_CODES.API_KEY_SCOPE_NOT_AVAILABLE }),
    );
  });

  it('rejects an expiry that is already in the past', () => {
    expect(() => issue({ expiresAt: new Date(Date.now() - 1000) })).toThrow(DomainException);
  });

  it('accepts a future expiry', () => {
    const expiresAt = new Date(Date.now() + 60_000);

    expect(issue({ expiresAt }).entity.expiresAt).toEqual(expiresAt);
  });

  it('deduplicates repeated scopes', () => {
    const { entity } = issue({
      scopes: [PERMISSIONS.FEATURE_FLAG_READ, PERMISSIONS.FEATURE_FLAG_READ],
    });

    expect(entity.scopes).toEqual([PERMISSIONS.FEATURE_FLAG_READ]);
  });

  it('trims the name', () => {
    expect(issue({ name: '  CI bot  ' }).entity.name).toBe('CI bot');
  });

  it('rejects a name that is empty once trimmed', () => {
    expect(() => issue({ name: '   ' })).toThrow(expect.objectContaining({ kind: 'validation' }));
  });

  describe('at a given time', () => {
    const now = new Date('2026-08-01T12:00:00.000Z');
    const live = {
      id: '019dd1a5-9235-70db-8d57-54ef90800003',
      organizationId: ORG_ID,
      name: 'CI bot',
      prefix: 'sk_12345678',
      keyHash: 'digest',
      scopes: [PERMISSIONS.FEATURE_FLAG_READ],
      createdById: USER_ID,
      lastUsedAt: null,
      expiresAt: null,
      revokedAt: null,
      createdAt: now,
      updatedAt: now,
    };

    it.each([
      ['a key that never expires', {}, true],
      ['a key one millisecond before its expiry', { expiresAt: new Date(+now + 1) }, true],
      ['a key at the moment of its expiry', { expiresAt: now }, false],
      ['a revoked key that never expires', { revokedAt: now }, false],
    ])('is usable or not for %s', (_case, overrides, usable) => {
      expect(ApiKey.reconstitute({ ...live, ...overrides }).isUsableAt(now)).toBe(usable);
    });

    it.each([
      { lastUse: 'never', lastUsedAt: null, records: true },
      { lastUse: 'one minute ago', lastUsedAt: new Date(+now - 60_000), records: true },
      { lastUse: 'less than one minute ago', lastUsedAt: new Date(+now - 59_999), records: false },
    ])('records the use when the last use was $lastUse: $records', ({ lastUsedAt, records }) => {
      expect(ApiKey.reconstitute({ ...live, lastUsedAt }).recordsUseAt(now)).toBe(records);
    });
  });
});
