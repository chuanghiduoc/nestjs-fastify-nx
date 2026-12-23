import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { correctAuthSpec, type AuthEndpoint } from './better-auth-spec-corrections';

const ok = (schema: object) => ({ '200': { content: { 'application/json': { schema } } } });
const TEAM = { type: 'object', $ref: '#/components/schemas/Team' };

const roleQuery = z
  .object({ organizationId: z.string().optional() })
  .and(z.union([z.object({ roleName: z.string() }), z.object({ roleId: z.string() })]))
  .optional();

const ENDPOINTS: AuthEndpoint[] = [
  { path: '/organization/get-role', options: { method: 'GET', query: roleQuery } },
  {
    path: '/delete-user/callback',
    options: { method: 'GET', query: z.object({ token: z.string(), next: z.string().optional() }) },
  },
  { path: '/sign-up/email', options: { method: 'POST', body: z.object({ email: z.string() }) } },
  { path: '/sign-out', options: { method: 'POST', body: z.object({}).optional() } },
];

function buildPaths() {
  return {
    '/get-session': { get: {}, post: {} },
    '/organization/get-role': { get: {} as { parameters?: object[] } },
    '/delete-user/callback': {
      get: {
        parameters: [
          { name: 'token', in: 'query', schema: { type: 'string' } },
          { name: 'next', in: 'query', schema: { type: 'string' } },
        ],
      },
    },
    '/sign-up/email': { post: { requestBody: {} } },
    '/sign-out': { post: { requestBody: { required: false } } },
    '/organization/set-active-team': { post: { responses: ok(TEAM) } },
    '/organization/delete': { post: { responses: ok({ type: 'string' }) } },
    '/organization/leave': { post: { responses: { '400': { description: 'Bad Request' } } } },
  };
}

describe('correctAuthSpec', () => {
  it('documents query fields that the generator drops for composed schemas', () => {
    const paths = buildPaths();
    correctAuthSpec(paths, ENDPOINTS, { deferSessionRefresh: false });

    expect(paths['/organization/get-role'].get.parameters).toEqual(
      ['organizationId', 'roleName', 'roleId'].map((name) => ({
        name,
        in: 'query',
        schema: { type: 'string' },
      })),
    );
  });

  it('marks only the inputs that the endpoint rejects when absent as required', () => {
    const paths = buildPaths();
    correctAuthSpec(paths, ENDPOINTS, { deferSessionRefresh: false });

    expect(paths['/delete-user/callback'].get.parameters).toMatchObject([
      { name: 'token', required: true },
      { name: 'next' },
    ]);
    expect(paths['/delete-user/callback'].get.parameters[1]).not.toHaveProperty('required');
    expect(paths['/sign-up/email'].post.requestBody).toEqual({ required: true });
    expect(paths['/sign-out'].post.requestBody).toEqual({ required: false });
  });

  it('documents the results that the handlers return', () => {
    const paths = buildPaths();
    correctAuthSpec(paths, ENDPOINTS, { deferSessionRefresh: false });

    expect(paths['/organization/set-active-team'].post.responses).toEqual(
      ok({ nullable: true, allOf: [{ $ref: TEAM.$ref }] }),
    );
    expect(paths['/organization/delete'].post.responses).toEqual(
      ok({ $ref: '#/components/schemas/Organization' }),
    );
  });

  it('documents the result of an operation that the generator describes only by its errors', () => {
    const paths = buildPaths();
    correctAuthSpec(paths, ENDPOINTS, { deferSessionRefresh: false });

    expect(paths['/organization/leave'].post.responses).toEqual({
      '200': {
        description: 'Success',
        content: { 'application/json': { schema: { $ref: '#/components/schemas/Member' } } },
      },
      '400': { description: 'Bad Request' },
    });
  });

  it.each([true, false])(
    'documents POST /get-session only with a deferred refresh: %s',
    (deferSessionRefresh) => {
      const paths = buildPaths();
      correctAuthSpec(paths, ENDPOINTS, { deferSessionRefresh });

      expect('post' in paths['/get-session']).toBe(deferSessionRefresh);
    },
  );
});
