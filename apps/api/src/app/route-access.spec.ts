import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, MODULE_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { MetadataScanner } from '@nestjs/core';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  ALLOW_API_KEY_KEY,
  ANY_SIGNED_IN_CALLER_KEY,
  IS_PUBLIC_KEY,
} from '@nestjs-fastify-nx/infra/auth';
import { ROLES_KEY } from '@nestjs-fastify-nx/infra/auth/testing';
import { REQUIRED_PERMISSIONS_KEY } from '@nestjs-fastify-nx/infra/authorization';
import { API_KEY_SCOPES } from '@nestjs-fastify-nx/modules/api-keys';

type ClassRef = abstract new (...args: never[]) => unknown;

interface ModuleParts {
  readonly module?: ClassRef;
  readonly imports?: readonly unknown[];
  readonly controllers?: readonly unknown[];
  readonly providers?: readonly unknown[];
}

interface Handler {
  readonly owner: ClassRef;
  readonly method: object;
}

const PUBLIC = 'public';
const ANY_SIGNED_IN_CALLER = 'any signed-in caller';
const PLATFORM_ADMIN = 'platform role ADMIN';
const API_KEY = 'api key';

const DECLARED_ACCESS: Readonly<Record<string, readonly string[]>> = {
  'GET /': [PUBLIC],
  'GET /errors': [PUBLIC],
  'GET /errors/:slug': [PUBLIC],
  'GET /health': [PUBLIC],
  'GET /health/dependencies': [PUBLIC],
  'GET /health/live': [PUBLIC],
  'GET /health/ready': [PUBLIC],
  'GET /metrics': [PUBLIC],
  'GET /storage/local/objects': [PUBLIC],
  'POST /storage/local/uploads': [PUBLIC],

  'GET /admin/users': ['member:read'],

  'GET /api-keys': ['api_key:read'],
  'POST /api-keys': ['api_key:create'],
  'DELETE /api-keys/:id': ['api_key:revoke'],

  'GET /audit-logs': ['audit_log:read'],

  'GET /feature-flags': ['feature_flag:read', API_KEY],
  'GET /feature-flags/evaluate': ['feature_flag:read', API_KEY],
  'POST /feature-flags': ['feature_flag:manage'],
  'PATCH /feature-flags/:id': ['feature_flag:manage'],
  'DELETE /feature-flags/:id': ['feature_flag:manage'],

  'GET /notifications': ['notification:read'],
  'GET /notifications/unread-count': ['notification:read'],
  'POST /notifications/:id/read': ['notification:update'],
  'POST /notifications/read-all': ['notification:update'],

  'GET /organizations/current': ['organization:read'],
  'GET /organizations/current/deletion': ['organization:read'],
  'POST /organizations/current/deletion': ['organization:delete'],
  'POST /organizations/current/deletion/confirm': ['organization:delete'],
  'DELETE /organizations/current/deletion': ['organization:delete'],
  'GET /organizations/current/invitations': ['invitation:read'],
  'DELETE /organizations/current/invitations/:id': ['invitation:cancel'],
  'GET /organizations/current/roles': ['role:read'],
  'POST /organizations/current/roles': ['role:create'],
  'PATCH /organizations/current/roles/:role': ['role:update'],
  'DELETE /organizations/current/roles/:role': ['role:delete'],
  'GET /organizations/current/teams': ['team:read'],
  'POST /organizations/current/teams': ['team:create'],
  'PATCH /organizations/current/teams/:id': ['team:update'],
  'DELETE /organizations/current/teams/:id': ['team:delete'],

  'GET /sessions': ['session:read'],
  'DELETE /sessions/:id': ['session:revoke'],
  'POST /sessions/revoke-others': ['session:revoke'],

  'GET /terms': ['term:read'],
  'GET /terms/:type/latest': ['term:read'],
  'GET /terms/acceptances': ['term:read'],
  'POST /terms/:id/accept': ['term:accept'],
  'GET /terms/drafts': [PLATFORM_ADMIN],
  'POST /terms': [PLATFORM_ADMIN],
  'POST /terms/:id/publish': [PLATFORM_ADMIN],

  'POST /upload': ['file:create'],
  'POST /upload/batch': ['file:create'],
  'POST /upload/presign': ['file:create'],
  'POST /upload/confirm': ['file:create'],
  'GET /upload/:id': [ANY_SIGNED_IN_CALLER],
  'DELETE /upload/:id': [ANY_SIGNED_IN_CALLER],

  'GET /users/me': [ANY_SIGNED_IN_CALLER],
  'PUT /users/:id/ban': [PLATFORM_ADMIN],
  'DELETE /users/:id/ban': [PLATFORM_ADMIN],
};

function isClass(value: unknown): value is ClassRef {
  return typeof value === 'function' && value.prototype !== undefined;
}

function partsOf(entry: unknown): ModuleParts {
  const dynamic = isClass(entry) ? { module: entry } : (entry as ModuleParts);
  const target = dynamic.module;
  if (!target) return dynamic;
  const declared = (key: string): unknown[] => Reflect.getMetadata(key, target) ?? [];
  return {
    module: target,
    imports: [...declared(MODULE_METADATA.IMPORTS), ...(dynamic.imports ?? [])],
    controllers: [...declared(MODULE_METADATA.CONTROLLERS), ...(dynamic.controllers ?? [])],
    providers: [...declared(MODULE_METADATA.PROVIDERS), ...(dynamic.providers ?? [])],
  };
}

async function collectClasses(
  entry: unknown,
  seen: Set<unknown>,
  found: Set<ClassRef>,
): Promise<void> {
  const resolved: unknown = await entry;
  const reference = resolved as { forwardRef?: () => unknown } | undefined;
  const target = reference?.forwardRef ? reference.forwardRef() : resolved;
  if (!target || seen.has(target)) return;
  seen.add(target);
  const parts = partsOf(target);
  for (const candidate of [...(parts.controllers ?? []), ...(parts.providers ?? [])]) {
    if (isClass(candidate)) found.add(candidate);
  }
  for (const child of parts.imports ?? []) await collectClasses(child, seen, found);
}

function handlersOf(owner: ClassRef): Handler[] {
  const prototype = owner.prototype as Record<string, unknown>;
  return new MetadataScanner()
    .getAllMethodNames(prototype)
    .map((name) => ({ owner, method: prototype[name] as object }));
}

function metadataOf<T>({ owner, method }: Handler, key: string): T | undefined {
  return Reflect.getMetadata(key, method) ?? Reflect.getMetadata(key, owner);
}

function declaredAccess(handler: Handler): string[] {
  const roles = metadataOf<string[]>(handler, ROLES_KEY) ?? [];
  return [
    ...(metadataOf(handler, IS_PUBLIC_KEY) ? [PUBLIC] : []),
    ...(metadataOf(handler, ANY_SIGNED_IN_CALLER_KEY) ? [ANY_SIGNED_IN_CALLER] : []),
    ...roles.map((role) => `platform role ${role}`),
    ...(metadataOf<string[]>(handler, REQUIRED_PERMISSIONS_KEY) ?? []),
    ...(metadataOf(handler, ALLOW_API_KEY_KEY) ? [API_KEY] : []),
  ];
}

function routesOf(handler: Handler): [string, string[]][] {
  const verb: RequestMethod | undefined = Reflect.getMetadata(METHOD_METADATA, handler.method);
  if (verb === undefined) return [];
  const prefixes = [Reflect.getMetadata(PATH_METADATA, handler.owner)].flat() as string[];
  const paths = [Reflect.getMetadata(PATH_METADATA, handler.method)].flat() as string[];
  return prefixes.flatMap((prefix) =>
    paths.map((path): [string, string[]] => {
      const segments = `${prefix}/${path}`.split('/').filter(Boolean);
      return [`${RequestMethod[verb]} /${segments.join('/')}`, declaredAccess(handler)];
    }),
  );
}

const byRoute = ([a]: readonly [string, unknown], [b]: readonly [string, unknown]): number =>
  a < b ? -1 : 1;

describe('route access', () => {
  let handlers: Handler[];

  beforeAll(async () => {
    vi.stubEnv('ENABLE_METRICS', 'true');
    vi.stubEnv('STORAGE_DRIVER', 'local');
    const { AppModule } = await import('./app.module');
    const classes = new Set<ClassRef>();
    await collectClasses(AppModule, new Set(), classes);
    handlers = [...classes].flatMap(handlersOf);
  });

  afterAll(() => {
    vi.unstubAllEnvs();
  });

  it('is exactly the declared access of each route of the application', () => {
    const routes = handlers.flatMap(routesOf);

    expect(routes.sort(byRoute)).toEqual(Object.entries(DECLARED_ACCESS).sort(byRoute));
  });

  it('gives an API key exactly the scopes of the routes that accept one', () => {
    const permissions = handlers
      .filter((handler) => metadataOf(handler, ALLOW_API_KEY_KEY))
      .flatMap((handler) => metadataOf<string[]>(handler, REQUIRED_PERMISSIONS_KEY) ?? []);

    expect([...API_KEY_SCOPES].sort()).toEqual([...new Set(permissions)].sort());
  });
});
