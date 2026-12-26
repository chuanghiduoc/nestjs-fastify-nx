import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createTestApp, type TestAppContext } from './test-app';
import { signUp, type Actor } from './security/security-helpers';

const FLAGS = '/api/v1/feature-flags';
const LONG_NAME_LENGTHS = [1600, 6400] as const;
const TRANSLATION_LIKE_PIECE = '$t(a,';
const TRANSLATION_SYNTAX_NAME = '$t(common.greeting)';

function unknownFieldName(length: number, piece: string): string {
  let name = '';
  while (name.length < length) name += piece;
  return name.slice(0, length);
}

describe('validation error for an unknown field name through HTTP', () => {
  let ctx: TestAppContext;
  let owner: Actor;

  beforeAll(async () => {
    ctx = await createTestApp();
    await ctx.cleaner.truncateAll();
    owner = await signUp(ctx, 'field-name');
  }, 60_000);

  async function answer(name: string) {
    const res = await request(ctx.app.getHttpServer())
      .post(FLAGS)
      .set('Cookie', owner.cookie)
      .send({ key: 'valid.key', [name]: true });
    return { status: res.status, body: res.body as Record<string, unknown> };
  }

  function expectUnknownField(
    result: { status: number; body: Record<string, unknown> },
    name: string,
  ): void {
    expect(result.status).toBe(422);
    expect(result.body['status']).toBe(422);
    expect(result.body['code']).toBe('validation_failed');
    expect(result.body['errors']).toEqual([
      {
        path: name,
        code: 'unknown_field',
        message: `${name} is not a recognised field.`,
        messageKey: 'validation.unknown_field',
        rule: 'whitelistValidation',
      },
    ]);
  }

  it('keeps the field name in the translated message of a validation error', async () => {
    expectUnknownField(await answer('name'), 'name');
  });

  it.each(LONG_NAME_LENGTHS)(
    'keeps a plain field name of %i characters in the translated message',
    async (length) => {
      const name = unknownFieldName(length, 'a');

      expectUnknownField(await answer(name), name);
    },
  );

  it.each(LONG_NAME_LENGTHS)(
    'keeps a translation-like field name of %i characters in the translated message',
    async (length) => {
      const name = unknownFieldName(length, TRANSLATION_LIKE_PIECE);

      expectUnknownField(await answer(name), name);
    },
  );

  it.each(LONG_NAME_LENGTHS)(
    'keeps repeated translation keys of %i characters literal in the field path',
    async (length) => {
      const name = unknownFieldName(length, TRANSLATION_SYNTAX_NAME);

      expectUnknownField(await answer(name), name);
    },
  );

  it('does not replace translation syntax in a field name with another translation', async () => {
    expectUnknownField(await answer(TRANSLATION_SYNTAX_NAME), TRANSLATION_SYNTAX_NAME);
  });
});
