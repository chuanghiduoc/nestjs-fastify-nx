import { DomainException } from '@nestjs-fastify-nx/core';
import { ERROR_CODES, fieldProblem, I18N_KEYS } from '@nestjs-fastify-nx/contracts';

export function requireVerifiedEmail({ emailVerified }: { readonly emailVerified: boolean }): void {
  if (emailVerified) return;

  throw new DomainException(
    fieldProblem({
      kind: 'forbidden',
      code: ERROR_CODES.EMAIL_NOT_VERIFIED,
      messageKey: I18N_KEYS.errors.auth.email_not_verified,
      path: 'session.user.emailVerified',
      message: 'Verify the email address of your account first',
    }),
  );
}
