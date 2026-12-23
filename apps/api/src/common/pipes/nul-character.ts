import { validatorToCode, type ValidationErrorItemDto } from '@nestjs-fastify-nx/contracts';
import { mapConstraintToI18nKey } from '@nestjs-fastify-nx/infra/i18n';
import { appendPath } from './validation-exception';

const NUL_CHARACTER = '\u0000';
const UNPAIRED_SURROGATE = /\p{Surrogate}/u;
const NUL_CHARACTER_RULE = 'nulCharacter';

interface PendingValue {
  readonly path: string;
  readonly value: unknown;
}

function hasFields(value: unknown): value is object {
  return typeof value === 'object' && value !== null && !ArrayBuffer.isView(value);
}

function isUnstorable(text: string): boolean {
  return text.includes(NUL_CHARACTER) || UNPAIRED_SURROGATE.test(text);
}

function findNulCharacter(input: unknown, rootPath: string): string | undefined {
  const pending: PendingValue[] = [{ path: rootPath, value: input }];
  for (let current = pending.pop(); current; current = pending.pop()) {
    const { path, value } = current;
    if (typeof value === 'string' && isUnstorable(value)) return path;
    if (!hasFields(value)) continue;
    for (const [key, child] of Object.entries(value)) {
      if (isUnstorable(key)) return path;
      pending.push({ path: appendPath(path, key), value: child });
    }
  }
  return undefined;
}

export function findNulCharacterError(
  input: unknown,
  rootPath = '',
): ValidationErrorItemDto | undefined {
  const path = findNulCharacter(input, rootPath);
  if (path === undefined) return undefined;
  return {
    path,
    code: validatorToCode(NUL_CHARACTER_RULE),
    message: 'must not contain a NUL character or an unpaired surrogate',
    messageKey: mapConstraintToI18nKey(NUL_CHARACTER_RULE),
    rule: NUL_CHARACTER_RULE,
  };
}
