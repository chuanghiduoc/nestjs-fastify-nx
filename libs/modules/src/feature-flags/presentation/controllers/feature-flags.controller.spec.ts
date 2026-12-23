import { describe, expect, it, vi } from 'vitest';
import type { CommandBus, QueryBus } from '@nestjs/cqrs';
import { CursorPaginationDto } from '@nestjs-fastify-nx/contracts';
import type { AuthenticatedApiKey, AuthenticatedSession } from '@nestjs-fastify-nx/infra/auth';
import { PERMISSIONS } from '@nestjs-fastify-nx/shared';
import { FeatureFlagsController } from './feature-flags.controller';

const ORG_ID = '019dd1a5-9235-70db-8d57-54ef91900001';
const MACHINE_ORG_ID = '019dd1a5-9235-70db-8d57-54ef91900004';
const MACHINE_PRINCIPAL_ID = '019dd1a5-9235-70db-8d57-54ef91900003';

const SESSION: AuthenticatedSession = {
  userId: '019dd1a5-9235-70db-8d57-54ef91900002',
  email: 'owner@example.com',
  emailVerified: true,
  name: 'Owner',
  role: 'USER',
  status: 'ACTIVE',
  sessionId: 's-1',
  organizationId: ORG_ID,
};

const API_KEY: AuthenticatedApiKey = {
  apiKeyId: MACHINE_PRINCIPAL_ID,
  organizationId: MACHINE_ORG_ID,
  scopes: [PERMISSIONS.FEATURE_FLAG_READ],
};

describe('FeatureFlagsController', () => {
  function build() {
    const queryBus = { execute: vi.fn() };
    const commandBus = { execute: vi.fn() };
    return {
      queryBus,
      commandBus,
      controller: new FeatureFlagsController(
        queryBus as unknown as QueryBus,
        commandBus as unknown as CommandBus,
      ),
    };
  }

  it('scopes a machine caller by the organization the key was issued for', async () => {
    const { queryBus, controller } = build();
    queryBus.execute.mockResolvedValue({ data: [], hasMore: false, lastCursor: null });

    await controller.list(undefined, API_KEY, new CursorPaginationDto());

    expect(queryBus.execute).toHaveBeenCalledWith(
      expect.objectContaining({ organizationId: MACHINE_ORG_ID }),
    );
  });

  it('buckets a session caller by their user id and a machine caller by the key id', async () => {
    const { queryBus, controller } = build();
    queryBus.execute.mockResolvedValue({ flags: {} });

    await controller.evaluate(SESSION, undefined);
    await controller.evaluate(undefined, API_KEY);

    expect(queryBus.execute).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ organizationId: ORG_ID, subjectId: SESSION.userId }),
    );
    expect(queryBus.execute).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ organizationId: MACHINE_ORG_ID, subjectId: API_KEY.apiKeyId }),
    );
  });
});
