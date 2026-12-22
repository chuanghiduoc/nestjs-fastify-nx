import { MODULE_METADATA } from '@nestjs/common/constants';
import { describe, expect, it } from 'vitest';
import { ALLOW_API_KEY_KEY } from '@nestjs-fastify-nx/infra/auth';
import { REQUIRED_PERMISSIONS_KEY } from '@nestjs-fastify-nx/infra/authorization';
import { API_KEY_SCOPES } from '@nestjs-fastify-nx/modules/api-keys';
import { AppModule } from './app.module';

type ClassRef = abstract new (...args: never[]) => unknown;

interface ModuleParts {
  readonly module?: ClassRef;
  readonly imports?: readonly unknown[];
  readonly controllers?: readonly unknown[];
  readonly providers?: readonly unknown[];
}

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

async function collectHandlers(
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
  for (const child of parts.imports ?? []) await collectHandlers(child, seen, found);
}

function machineRoutePermissions(handlerClass: ClassRef): string[] {
  const prototype = handlerClass.prototype as object;
  return Object.getOwnPropertyNames(prototype).flatMap((name) => {
    const method: unknown = Object.getOwnPropertyDescriptor(prototype, name)?.value;
    if (typeof method !== 'function') return [];
    const read = <T>(key: string): T | undefined =>
      Reflect.getMetadata(key, method) ?? Reflect.getMetadata(key, handlerClass);
    if (!read<boolean>(ALLOW_API_KEY_KEY)) return [];
    return read<string[]>(REQUIRED_PERMISSIONS_KEY) ?? [];
  });
}

describe('API key scopes', () => {
  it('are exactly the permissions of the routes that accept an API key', async () => {
    const handlers = new Set<ClassRef>();
    await collectHandlers(AppModule, new Set(), handlers);
    const permissions = new Set([...handlers].flatMap(machineRoutePermissions));

    expect([...API_KEY_SCOPES].sort()).toEqual([...permissions].sort());
  });
});
