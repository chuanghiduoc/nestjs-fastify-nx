import { describe, expect, it, vi } from 'vitest';
import type { QueryBus } from '@nestjs/cqrs';
import type { AuthenticatedSession } from '@nestjs-fastify-nx/infra/auth';
import { OrganizationsController } from './organizations.controller';

const SESSION: AuthenticatedSession = {
  userId: '019dd1a5-9235-70db-8d57-54ef91500002',
  email: 'owner@example.com',
  emailVerified: true,
  name: 'Owner',
  role: 'USER',
  status: 'ACTIVE',
  sessionId: 's-1',
  organizationId: undefined,
};

describe('OrganizationsController', () => {
  it('refuses when the session has no active organization', () => {
    const queryBus = { execute: vi.fn() };
    const controller = new OrganizationsController(queryBus as unknown as QueryBus);

    expect(() => controller.current(SESSION)).toThrow();
    expect(queryBus.execute).not.toHaveBeenCalled();
  });
});
