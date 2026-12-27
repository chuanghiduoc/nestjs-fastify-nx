import { DomainException } from '@nestjs-fastify-nx/core';
import { ERROR_CODES, fieldProblem, I18N_KEYS } from '@nestjs-fastify-nx/contracts';
import type { AuthenticatedSession } from './better-auth.types';

export function requireOrganizationId(session: AuthenticatedSession | undefined): string {
  if (session?.organizationId) return session.organizationId;

  throw new DomainException({
    ...fieldProblem({
      kind: 'forbidden',
      code: ERROR_CODES.ORGANIZATION_CONTEXT_REQUIRED,
      messageKey: I18N_KEYS.errors.auth.organization_context_required,
      path: 'session.activeOrganizationId',
      message: 'No active organization selected for this session',
    }),
    title: 'Organization context required',
  });
}
