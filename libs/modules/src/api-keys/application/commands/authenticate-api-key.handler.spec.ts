import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PERMISSIONS } from '@nestjs-fastify-nx/shared';
import { ApiKey } from '../../domain/entities/api-key.entity';
import { InMemoryApiKeyRepository } from '../../testing/in-memory-api-key-repository';
import { AuthenticateApiKeyCommand, AuthenticateApiKeyHandler } from './authenticate-api-key';

const ORG_ID = '019dd1a5-9235-70db-8d57-54ef90a00001';
const USER_ID = '019dd1a5-9235-70db-8d57-54ef90a00002';

describe('AuthenticateApiKeyHandler', () => {
  let repository: InMemoryApiKeyRepository;
  let handler: AuthenticateApiKeyHandler;

  beforeEach(() => {
    repository = new InMemoryApiKeyRepository();
    handler = new AuthenticateApiKeyHandler(repository);
  });

  function issue(expiresAt: Date | null = null) {
    const issued = ApiKey.issue({
      organizationId: ORG_ID,
      name: 'CI bot',
      scopes: [PERMISSIONS.FEATURE_FLAG_READ],
      createdById: USER_ID,
      grantedToIssuer: [PERMISSIONS.FEATURE_FLAG_READ],
      expiresAt,
    });
    repository.seed(issued.entity);
    return issued;
  }

  it('identifies the key and the organization behind the presented secret', async () => {
    const { entity, raw } = issue();

    await expect(handler.execute(new AuthenticateApiKeyCommand(raw))).resolves.toEqual({
      apiKeyId: entity.id,
      organizationId: ORG_ID,
      scopes: [PERMISSIONS.FEATURE_FLAG_READ],
    });
  });

  it('records the use of a key that it accepts', async () => {
    const { entity, raw } = issue();

    await handler.execute(new AuthenticateApiKeyCommand(raw));

    expect(repository.lastUseOf(entity.id)).toBeInstanceOf(Date);
  });

  it.each([
    ['59 seconds', 59_000, 0],
    ['60 seconds', 60_000, 1],
  ])('writes the next use of a key only after one minute (%s)', async (_age, ageMs, writes) => {
    const { entity, raw } = issue();
    await repository.recordUse(entity.id, new Date(0));
    const recordUse = vi.spyOn(repository, 'recordUse');
    vi.useFakeTimers({ now: ageMs });

    try {
      await handler.execute(new AuthenticateApiKeyCommand(raw));
    } finally {
      vi.useRealTimers();
    }

    expect(recordUse).toHaveBeenCalledTimes(writes);
  });

  it('refuses an unknown key', async () => {
    const { raw } = issue();

    await expect(handler.execute(new AuthenticateApiKeyCommand(`${raw}x`))).resolves.toBeNull();
  });

  it('refuses a revoked key and does not record a use', async () => {
    const { entity, raw } = issue();
    await repository.revoke(ORG_ID, entity.id);

    await expect(handler.execute(new AuthenticateApiKeyCommand(raw))).resolves.toBeNull();
    expect(repository.lastUseOf(entity.id)).toBeUndefined();
  });

  it('refuses a key after its expiry', async () => {
    const expiresAt = new Date(Date.now() + 60_000);
    const { raw } = issue(expiresAt);
    vi.useFakeTimers({ now: expiresAt });

    try {
      await expect(handler.execute(new AuthenticateApiKeyCommand(raw))).resolves.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('accepts the key while the record of its use is still pending', async () => {
    const { raw } = issue();
    vi.spyOn(repository, 'recordUse').mockReturnValue(new Promise(() => undefined));

    await expect(handler.execute(new AuthenticateApiKeyCommand(raw))).resolves.not.toBeNull();
  });

  it('accepts the key and warns when the record of its use fails', async () => {
    const { entity, raw } = issue();
    const err = new Error('write failed');
    vi.spyOn(repository, 'recordUse').mockRejectedValue(err);
    const warn = vi.spyOn(handler['logger'], 'warn').mockImplementation(() => undefined);

    await expect(handler.execute(new AuthenticateApiKeyCommand(raw))).resolves.not.toBeNull();

    await vi.waitFor(() =>
      expect(warn).toHaveBeenCalledWith(
        { err, apiKeyId: entity.id },
        'Failed to record API key last-used timestamp',
      ),
    );
    expect(JSON.stringify(warn.mock.calls)).not.toContain(raw);
  });

  it('fails when the lookup fails, so an outage never reads as a refused key', async () => {
    const { raw } = issue();
    vi.spyOn(repository, 'findByHash').mockRejectedValue(new Error('database down'));

    await expect(handler.execute(new AuthenticateApiKeyCommand(raw))).rejects.toThrow(
      'database down',
    );
  });
});
