import type { z } from 'zod';
import { validatorToCode, type ValidationErrorItemDto } from '@nestjs-fastify-nx/contracts';
import { mapConstraintToI18nKey } from '@nestjs-fastify-nx/infra/i18n';
import { appendPath } from '../pipes';

export const RULES = {
  isArray: 'isArray',
  isDate: 'isDate',
  isEnum: 'isEnum',
  isObject: 'isObject',
  isString: 'isString',
  isUuid: 'isUuid',
  maxLength: 'maxLength',
  min: 'min',
} as const;

const MESSAGES: Readonly<Record<string, string>> = {
  isArray: 'must be a list',
  isDate: 'must be an ISO 8601 date and time in the years 0001 to 9999',
  isEnum: 'must be one of the permitted values',
  isObject: 'must be an object',
  isString: 'must be a string',
  isUuid: 'must be a UUID',
  maxLength: 'is too long',
  min: `must be a whole number from 0 to ${Number.MAX_SAFE_INTEGER}`,
} satisfies Record<keyof typeof RULES, string>;

export function findSchemaErrors(schema: z.ZodType, input: unknown): ValidationErrorItemDto[] {
  const { error } = schema.safeParse(input);
  return (error?.issues ?? []).map(({ path, message: rule }) => ({
    path: path.map(String).reduce(appendPath, ''),
    code: validatorToCode(rule),
    message: MESSAGES[rule] ?? 'is not valid',
    messageKey: mapConstraintToI18nKey(rule),
    rule,
  }));
}
