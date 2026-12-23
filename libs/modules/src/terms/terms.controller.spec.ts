import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import { ForbiddenException, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { RolesGuard, type AuthenticatedSession } from '@nestjs-fastify-nx/infra/auth';
import { REQUIRED_PERMISSIONS_KEY } from '@nestjs-fastify-nx/infra/authorization';
import { TermsController } from './terms.controller';

const SESSION: AuthenticatedSession = {
  userId: '019dd1a5-9235-70db-8d57-54ef92000001',
  email: 'member@example.com',
  emailVerified: true,
  name: 'Member',
  role: 'USER',
  status: 'ACTIVE',
  sessionId: 's-1',
  organizationId: '019dd1a5-9235-70db-8d57-54ef92000002',
};

describe('TermsController platform gating', () => {
  function contextFor(
    handler: (...args: never[]) => unknown,
    user: AuthenticatedSession,
  ): ExecutionContext {
    return {
      getHandler: () => handler,
      getClass: () => TermsController,
      getType: () => 'http',
      switchToHttp: () => ({ getRequest: () => ({ user }) }),
    } as unknown as ExecutionContext;
  }

  const guard = new RolesGuard(new Reflector());
  const platformAdmin: AuthenticatedSession = { ...SESSION, role: 'ADMIN' };

  it.each([
    ['create', TermsController.prototype.create],
    ['publish', TermsController.prototype.publish],
    ['drafts', TermsController.prototype.drafts],
  ])('refuses %s to a tenant owner without the platform ADMIN role', (_name, handler) => {
    expect(() => guard.canActivate(contextFor(handler, SESSION))).toThrow(ForbiddenException);
    expect(Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, handler)).toBeUndefined();
  });

  it.each([
    ['create', TermsController.prototype.create],
    ['publish', TermsController.prototype.publish],
    ['drafts', TermsController.prototype.drafts],
  ])('admits %s to a platform ADMIN', (_name, handler) => {
    expect(guard.canActivate(contextFor(handler, platformAdmin))).toBe(true);
  });

  it('keeps the read and accept routes on the organization axis', () => {
    for (const handler of [
      TermsController.prototype.list,
      TermsController.prototype.acceptances,
      TermsController.prototype.latest,
      TermsController.prototype.accept,
    ]) {
      expect(guard.canActivate(contextFor(handler, SESSION))).toBe(true);
      expect(Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, handler)).toBeDefined();
    }
  });
});
