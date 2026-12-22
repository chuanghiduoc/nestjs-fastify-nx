import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { z } from 'zod';
import { BETTER_AUTH_INSTANCE, type BetterAuthInstance } from '@nestjs-fastify-nx/infra/auth';
import { createTestApp, resetRateLimitBudget, type TestAppContext } from './test-app';
import { signUp } from './security/security-helpers';

const ID_FIELD = /^id$|Id$|IdOrEmail$/;
const MALFORMED_ID = 'not-an-id';

interface FieldSchema {
  readonly properties?: Readonly<Record<string, FieldSchema>>;
  readonly anyOf?: readonly FieldSchema[];
  readonly allOf?: readonly FieldSchema[];
  readonly oneOf?: readonly FieldSchema[];
}

interface OrganizationEndpoint {
  readonly path: string;
  readonly options: { readonly body?: z.ZodType; readonly query?: z.ZodType };
}

function isOrganizationEndpoint(endpoint: unknown): endpoint is OrganizationEndpoint {
  return (
    typeof endpoint === 'function' &&
    'path' in endpoint &&
    typeof endpoint.path === 'string' &&
    endpoint.path.startsWith('/organization/')
  );
}

function idFieldsOf(schema: FieldSchema, parent: readonly string[] = []): string[] {
  const variants = [schema.anyOf, schema.allOf, schema.oneOf].flatMap((options) => options ?? []);
  const fields = Object.entries(schema.properties ?? {}).flatMap(([name, field]) => {
    const path = [...parent, name];
    return [...(ID_FIELD.test(name) ? [path.join('.')] : []), ...idFieldsOf(field, path)];
  });
  return [...fields, ...variants.flatMap((variant) => idFieldsOf(variant, parent))];
}

function idFieldsIn(schema: z.ZodType | undefined): string[] {
  if (!schema) return [];
  const fields = z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }) as FieldSchema;
  return [...new Set(idFieldsOf(fields))];
}

function withMalformedId(field: string): object {
  return field
    .split('.')
    .reduceRight<unknown>((value, name) => ({ [name]: value }), MALFORMED_ID) as object;
}

describe('Malformed id in an organization request', () => {
  let ctx: TestAppContext;
  let cookie: string;
  let organizationId: string;

  beforeAll(async () => {
    ctx = await createTestApp();
    await ctx.cleaner.truncateAll();
    await resetRateLimitBudget();
    ({ cookie, organizationId } = await signUp(ctx, 'malformed-id'));
  }, 60_000);

  function send(url: string, place: 'body' | 'query', input: object) {
    const server = request(ctx.app.getHttpServer());
    const call = place === 'body' ? server.post(url).send(input) : server.get(url).query(input);
    return call.set('Cookie', cookie);
  }

  it('gets a validation error for each id that Better Auth reads', async () => {
    const auth = ctx.app.get<BetterAuthInstance>(BETTER_AUTH_INSTANCE);
    const fields = Object.values<unknown>(auth.api)
      .filter(isOrganizationEndpoint)
      .flatMap(({ path, options }) => [
        ...idFieldsIn(options.body).map((field) => ({ path, field, place: 'body' as const })),
        ...idFieldsIn(options.query).map((field) => ({ path, field, place: 'query' as const })),
      ]);
    expect(fields).not.toEqual([]);

    for (const { path, field, place } of fields) {
      const { status, body } = await send(`/api/auth${path}`, place, withMalformedId(field));

      expect.soft({ path, status, body }).toMatchObject({
        path,
        status: 422,
        body: { code: 'validation_failed', errors: [{ path: field, code: 'invalid_uuid' }] },
      });
    }
  });

  it('accepts a request without an organization id', async () => {
    const response = await request(ctx.app.getHttpServer())
      .get('/api/auth/organization/get-full-organization')
      .set('Cookie', cookie)
      .expect(200);

    expect(response.body).toMatchObject({ id: organizationId });
  });
});
