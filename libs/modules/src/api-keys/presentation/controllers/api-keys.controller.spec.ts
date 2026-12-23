import { describe, expect, it, vi } from 'vitest';
import type { CommandBus, QueryBus } from '@nestjs/cqrs';
import type { AuthenticatedSession } from '@nestjs-fastify-nx/infra/auth';
import { ApiKeysController } from './api-keys.controller';
import { ListApiKeysFilterDto } from '../dto/api-keys.dto';

const SESSION: AuthenticatedSession = {
  userId: '019dd1a5-9235-70db-8d57-54ef91700002',
  email: 'owner@example.com',
  emailVerified: true,
  name: 'Owner',
  role: 'USER',
  status: 'ACTIVE',
  sessionId: 's-1',
  organizationId: undefined,
};

describe('ApiKeysController', () => {
  it('refuses when the session has no active organization', async () => {
    const queryBus = { execute: vi.fn() };
    const controller = new ApiKeysController(
      queryBus as unknown as QueryBus,
      { execute: vi.fn() } as unknown as CommandBus,
    );

    await expect(controller.list(SESSION, new ListApiKeysFilterDto())).rejects.toMatchObject({
      kind: 'forbidden',
    });
    expect(queryBus.execute).not.toHaveBeenCalled();
  });
});
