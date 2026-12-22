import { UnprocessableEntityException } from '@nestjs/common';
import { z } from 'zod';
import { ERROR_CODES, I18N_KEYS, type ValidationErrorItemDto } from '@nestjs-fastify-nx/contracts';

export function toValidationException(
  errors: ValidationErrorItemDto[],
): UnprocessableEntityException {
  return new UnprocessableEntityException({
    code: ERROR_CODES.VALIDATION_FAILED,
    // GlobalExceptionFilter rewrites title/message from these keys based on the resolved locale.
    title: I18N_KEYS.validation.failed_title,
    message: I18N_KEYS.validation.failed_detail,
    errors,
  });
}

// Numeric index uses bracket notation to avoid ambiguity with property names that look like numbers.
export function appendPath(parent: string, property: string): string {
  if (!parent) return property;
  return z.regexes.integer.test(property) ? `${parent}[${property}]` : `${parent}.${property}`;
}
