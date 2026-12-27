import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { OpenAPIObject } from '@nestjs/swagger';
import request from 'supertest';
import { AUTH_PATH_PREFIX, buildSwaggerDocument } from '../../src/common/swagger/swagger.config';
import { createTestApp, resetRateLimitBudget, type TestAppContext } from '../test-app';
import { signUp } from './security-helpers';

type PathItem = OpenAPIObject['paths'][string];
type Operation = NonNullable<PathItem['get']>;

interface Route {
  readonly name: string;
  readonly method: string;
  readonly path: string;
  readonly operation: Operation;
}

const METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;
const PUBLIC_ROUTES = ['', '/health', '/health/dependencies', '/health/live', '/health/ready'].map(
  (path) => `GET /api/v1${path}`,
);
const UUID_V4 = '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d';
const PATH_PARAMETER = /\{(\w+)\}/g;

function routesOf(document: OpenAPIObject): Route[] {
  return Object.entries(document.paths)
    .filter(([path]) => !path.startsWith(AUTH_PATH_PREFIX))
    .flatMap(([path, item]) =>
      METHODS.flatMap((method) => {
        const operation = item[method];
        return operation
          ? [{ name: `${method.toUpperCase()} ${path}`, method, path, operation }]
          : [];
      }),
    );
}

function uuidParametersOf({ operation }: Route): string[] {
  return (operation.parameters ?? []).flatMap((parameter) =>
    'in' in parameter &&
    parameter.in === 'path' &&
    parameter.schema &&
    'format' in parameter.schema &&
    parameter.schema.format === 'uuid'
      ? [parameter.name]
      : [],
  );
}

describe('contract of every route', () => {
  let ctx: TestAppContext;
  let routes: Route[];

  beforeAll(async () => {
    ctx = await createTestApp();
    routes = routesOf(await buildSwaggerDocument(ctx.app));
  }, 60_000);

  beforeEach(resetRateLimitBudget);

  async function call({ method, path }: Route, cookie?: string): Promise<string> {
    const url = path.replace(PATH_PARAMETER, UUID_V4);
    const pending = request(ctx.app.getHttpServer())[method as (typeof METHODS)[number]](url);
    const res = await (cookie ? pending.set('Cookie', cookie) : pending);
    return `${res.status} ${res.headers['content-type'] ?? ''}`;
  }

  async function answersOf(targets: readonly Route[], cookie?: string) {
    const answers: Record<string, string> = {};
    for (const route of targets) answers[route.name] = await call(route, cookie);
    return answers;
  }

  const expected = (targets: readonly Route[], answer: string) =>
    Object.fromEntries(targets.map(({ name }) => [name, expect.stringMatching(answer)]));

  it('refuses a caller without a session, except on the public routes', async () => {
    const protectedRoutes = routes.filter(({ name }) => !PUBLIC_ROUTES.includes(name));

    expect(protectedRoutes.length).toBeGreaterThan(0);
    expect(await answersOf(protectedRoutes)).toEqual(
      expected(protectedRoutes, '^401 application/problem\\+json'),
    );
  });

  it('documents the session of exactly the protected routes', () => {
    const undocumented = routes.filter(({ operation }) => !operation.security?.length);

    expect(undocumented.map(({ name }) => name).sort()).toEqual([...PUBLIC_ROUTES].sort());
  });

  it('refuses an id that is not a UUID v7', async () => {
    const { cookie, userId } = await signUp(ctx, 'route-contract');
    await ctx.prisma.db.orm.public.User.where({ id: userId }).updateFirst({ role: 'ADMIN' });
    const withId = routes.filter((route) => uuidParametersOf(route).length > 0);

    expect(withId.length).toBeGreaterThan(0);
    expect(await answersOf(withId, cookie)).toEqual(
      expected(withId, '^400 application/problem\\+json'),
    );
  });
});
