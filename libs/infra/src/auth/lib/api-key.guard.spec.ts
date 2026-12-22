import { describe, it, expect, vi } from 'vitest';
import { UnauthorizedException } from '@nestjs/common';
import type { ExecutionContext } from '@nestjs/common';
import type { Reflector } from '@nestjs/core';
import type { ClsService } from 'nestjs-cls';
import { REQUEST_CONTEXT_KEYS } from '@nestjs-fastify-nx/core';
import { PERMISSIONS, generateApiKey, generateId } from '@nestjs-fastify-nx/shared';
import { ApiKeyGuard } from './api-key.guard';
import { ALLOW_API_KEY_KEY } from './allow-api-key.decorator';
import { IS_PUBLIC_KEY } from './public.decorator';
import type { AuthenticatedApiKey } from './api-key.types';
import type { AuthPolicies } from './auth-policies';

// Minted through the production helper rather than hardcoded: a literal that looks like a
// live credential trips secret scanning, and this also pins the guard to the real key format.
const RAW_KEY = generateApiKey().raw;
const AUTHENTICATED: AuthenticatedApiKey = {
  apiKeyId: generateId(),
  organizationId: generateId(),
  scopes: [PERMISSIONS.FEATURE_FLAG_READ],
};

type RequestDouble = { headers: Record<string, string>; apiKey?: AuthenticatedApiKey };

function makeContext(
  headers: Record<string, string> = {},
  type: 'http' | 'ws' = 'http',
): { context: ExecutionContext; request: RequestDouble } {
  const request: RequestDouble = { headers };
  const context = {
    getHandler: () => undefined,
    getClass: () => undefined,
    getType: () => type,
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
  return { context, request };
}

// The guard asks the reflector two separate questions; a single mocked return value would make a
// route that is merely public look like one that opted into machine access.
function makeReflector(options: { isPublic?: boolean; allowApiKey?: boolean } = {}): Reflector {
  return {
    getAllAndOverride: vi.fn((key: string) => {
      if (key === IS_PUBLIC_KEY) return options.isPublic ?? false;
      if (key === ALLOW_API_KEY_KEY) return options.allowApiKey ?? false;
      return undefined;
    }),
  } as unknown as Reflector;
}

function makeCls(active = true): ClsService {
  return { isActive: () => active, set: vi.fn() } as unknown as ClsService;
}

function makeGuard(
  options: {
    result?: AuthenticatedApiKey | null;
    isPublic?: boolean;
    allowApiKey?: boolean;
    cls?: ClsService;
  } = {},
) {
  const { result = AUTHENTICATED, isPublic, allowApiKey = true, cls = makeCls() } = options;
  const authenticate = vi.fn().mockResolvedValue(result);
  const policies = { apiKeys: { authenticate } } as unknown as AuthPolicies;
  const guard = new ApiKeyGuard(makeReflector({ isPublic, allowApiKey }), policies, cls);
  return { guard, authenticate, cls };
}

describe('ApiKeyGuard', () => {
  it('passes through when no key is presented so the session guard can run', async () => {
    const { guard, authenticate } = makeGuard({ allowApiKey: false });
    const { context, request } = makeContext();

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(authenticate).not.toHaveBeenCalled();
    expect(request.apiKey).toBeUndefined();
  });

  it('ignores websocket contexts, which are authenticated at the socket layer', async () => {
    const { guard, authenticate } = makeGuard();
    const { context } = makeContext({ 'x-api-key': RAW_KEY }, 'ws');

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(authenticate).not.toHaveBeenCalled();
  });

  it('leaves a public route alone', async () => {
    const { guard, authenticate } = makeGuard({ isPublic: true });
    const { context } = makeContext({ 'x-api-key': RAW_KEY });

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(authenticate).not.toHaveBeenCalled();
  });

  // Refusing before the lookup is deliberate: it keeps the response from confirming whether the
  // key exists, and stops it reaching a handler that expects a session.
  it('refuses a key on a route that did not opt in, without a lookup', async () => {
    const { guard, authenticate } = makeGuard({ allowApiKey: false });
    const { context } = makeContext({ authorization: `Bearer ${RAW_KEY}` });

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(UnauthorizedException);
    expect(authenticate).not.toHaveBeenCalled();
  });

  it.each([
    ['the Authorization header', { authorization: `Bearer ${RAW_KEY}` }],
    ['the X-Api-Key header', { 'x-api-key': RAW_KEY }],
  ])('stamps the key and the tenant that %s identifies', async (_header, headers) => {
    const { guard, authenticate, cls } = makeGuard();
    const { context, request } = makeContext(headers);

    await expect(guard.canActivate(context)).resolves.toBe(true);

    expect(authenticate).toHaveBeenCalledWith(RAW_KEY);
    expect(request.apiKey).toEqual(AUTHENTICATED);
    expect(cls.set).toHaveBeenCalledWith(
      REQUEST_CONTEXT_KEYS.organizationId,
      AUTHENTICATED.organizationId,
    );
  });

  it('ignores an Authorization header that is not an api key', async () => {
    const { guard, authenticate } = makeGuard();
    const { context } = makeContext({ authorization: 'Bearer some.jwt.looking.value' });

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(authenticate).not.toHaveBeenCalled();
  });

  it('refuses a key that the api-keys context does not accept', async () => {
    const { guard, cls } = makeGuard({ result: null });
    const { context, request } = makeContext({ 'x-api-key': RAW_KEY });

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(UnauthorizedException);
    expect(request.apiKey).toBeUndefined();
    expect(cls.set).not.toHaveBeenCalled();
  });

  it('does not write to a closed CLS context', async () => {
    const { guard, cls } = makeGuard({ cls: makeCls(false) });
    const { context } = makeContext({ 'x-api-key': RAW_KEY });

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(cls.set).not.toHaveBeenCalled();
  });
});
