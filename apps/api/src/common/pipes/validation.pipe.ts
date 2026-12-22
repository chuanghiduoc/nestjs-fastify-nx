import { HttpStatus, ValidationPipe } from '@nestjs/common';
import type { ArgumentMetadata, ValidationError, ValidationPipeOptions } from '@nestjs/common';
import { validatorToCode, type ValidationErrorItemDto } from '@nestjs-fastify-nx/contracts';
import { mapConstraintToI18nKey, VALIDATION_CONSTRAINT_KEYS } from '@nestjs-fastify-nx/infra/i18n';
import { findNulCharacterError } from './nul-character';
import { appendPath, toValidationException } from './validation-exception';

export class ProblemDetailsValidationPipe extends ValidationPipe {
  constructor(options: ValidationPipeOptions = {}) {
    super({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      stopAtFirstError: false,
      errorHttpStatusCode: HttpStatus.UNPROCESSABLE_ENTITY,
      ...options,
      exceptionFactory: (validationErrors: ValidationError[] = []) =>
        toValidationException(flattenValidationErrors(validationErrors)),
    });
  }

  override async transform(value: unknown, metadata: ArgumentMetadata): Promise<unknown> {
    const nulCharacterError =
      metadata.type === 'custom' ? undefined : findNulCharacterError(value, metadata.data);
    if (nulCharacterError) throw toValidationException([nulCharacterError]);
    const transformed: unknown = await super.transform(value, metadata);
    return transformed;
  }
}

function flattenValidationErrors(
  errors: ValidationError[],
  parentPath = '',
): ValidationErrorItemDto[] {
  const flat: ValidationErrorItemDto[] = [];

  for (const err of errors) {
    const path = appendPath(parentPath, err.property);

    if (err.constraints) {
      for (const [rule, message] of Object.entries(err.constraints)) {
        flat.push({
          path,
          code: mapValidatorToCode(rule),
          // English message from class-validator — used as fallback when locale lookup misses.
          message,
          messageKey: mapConstraintToI18nKey(rule),
          rule,
          constraint: extractConstraintArgs(err, rule),
        });
      }
    }

    if (err.children && err.children.length > 0) {
      flat.push(...flattenValidationErrors(err.children, path));
    }
  }

  return flat;
}

function extractConstraintArgs(
  err: ValidationError,
  rule: string,
): Record<string, unknown> | undefined {
  const ctx = (err as { contexts?: Record<string, unknown> }).contexts?.[rule];
  if (ctx && typeof ctx === 'object') {
    return ctx as Record<string, unknown>;
  }
  return undefined;
}

function mapValidatorToCode(rule: string): string {
  return validatorToCode(rule);
}

export { VALIDATION_CONSTRAINT_KEYS };
