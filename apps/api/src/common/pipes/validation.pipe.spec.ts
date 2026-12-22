import { IsString } from 'class-validator';
import { describe, expect, it } from 'vitest';
import { UnprocessableEntityException, type ArgumentMetadata } from '@nestjs/common';
import { ProblemDetailsValidationPipe } from './validation.pipe';

class CredentialsDto {
  @IsString()
  apiKey!: string;
}

const NUL = '\u0000';

async function pathsRefused(value: unknown, metadata: ArgumentMetadata): Promise<string[]> {
  const pipe = new ProblemDetailsValidationPipe();
  const failure: unknown = await Promise.resolve(pipe.transform(value, metadata)).then(
    () => undefined,
    (error: unknown) => error,
  );
  if (!(failure instanceof UnprocessableEntityException)) return [];
  const { errors } = failure.getResponse() as { errors: Array<{ path: string }> };
  return errors.map(({ path }) => path);
}

describe('ProblemDetailsValidationPipe', () => {
  it.each<[string, unknown, ArgumentMetadata, string]>([
    ['a field', { apiKey: `a${NUL}b` }, { type: 'body', metatype: CredentialsDto }, 'apiKey'],
    [
      'a nested field',
      { rules: [{ value: 'a' }, { value: NUL }] },
      { type: 'body', metatype: Object },
      'rules[1].value',
    ],
    ['the name of a field', { meta: { [`a${NUL}`]: 1 } }, { type: 'body' }, 'meta'],
    ['a single parameter', `a${NUL}`, { type: 'param', metatype: String, data: 'role' }, 'role'],
  ])('refuses a NUL character in %s', async (_place, value, metadata, path) => {
    await expect(pathsRefused(value, metadata)).resolves.toEqual([path]);
  });

  it('does not read the value of a custom decorator', async () => {
    const request = { url: NUL };

    await expect(pathsRefused(request, { type: 'custom' })).resolves.toEqual([]);
  });

  it('answers for a body that is too deep for recursion', async () => {
    const depth = 200_000;
    const body: unknown = JSON.parse(`${'['.repeat(depth)}"\\u0000"${']'.repeat(depth)}`);

    await expect(pathsRefused(body, { type: 'body' })).resolves.toHaveLength(1);
  });

  it('never echoes an invalid client value in the error response', async () => {
    const pipe = new ProblemDetailsValidationPipe();

    try {
      await pipe.transform(
        { apiKey: 'sk-test-secret', unexpectedOtp: '123456' },
        { type: 'body', metatype: CredentialsDto },
      );
      throw new Error('Expected validation to fail');
    } catch (error) {
      const response = (
        error as { getResponse: () => { errors: Array<Record<string, unknown>> } }
      ).getResponse();
      const serialized = JSON.stringify(response);

      expect(response.errors.length).toBeGreaterThan(0);
      expect(response.errors.every((item) => !('received' in item))).toBe(true);
      expect(serialized).not.toContain('sk-test-secret');
      expect(serialized).not.toContain('123456');
    }
  });
});
