import { AsyncLocalStorage } from 'node:async_hooks';
import { Logger } from '@nestjs/common';
import { isAPIError } from 'better-auth/api';
import type { PrismaClient, TransactionClient } from '@nestjs-fastify-nx/infra/database';

class RejectedAuthResponse extends Error {}

type AuthMutation = 'deletion' | 'organization';
type DeferredWork = () => Promise<void>;

interface MutationScope {
  readonly client: TransactionClient;
  readonly deferred: DeferredWork[];
}

const ORGANIZATION_MUTATIONS = [
  '/organization/accept-invitation',
  '/organization/invite-member',
  '/organization/delete-role',
  '/organization/update-role',
] as const;

const logger = new Logger('AuthMutation');
type CommitFailure = (failure: unknown) => Promise<boolean>;

function resolveRoute(url: string): string {
  const path = new URL(url).pathname.replace(/\/+$/, '');
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

export function hasDeletionToken(body: unknown): boolean {
  if (typeof body !== 'object' || body === null || !('token' in body)) return false;
  return typeof body.token === 'string' && body.token.length > 0;
}

export async function authMutation(request: Request): Promise<AuthMutation | undefined> {
  const path = resolveRoute(request.url);
  if (path.endsWith('/delete-user/callback') && request.method === 'GET') return 'deletion';
  if (request.method !== 'POST') return undefined;
  if (ORGANIZATION_MUTATIONS.some((mutation) => path.endsWith(mutation))) return 'organization';
  if (!path.endsWith('/delete-user')) return undefined;
  try {
    const body: unknown = await request.clone().json();
    return hasDeletionToken(body) ? 'deletion' : undefined;
  } catch {
    return undefined;
  }
}

export async function commitDeletionProtocolOutcome(failure: unknown): Promise<boolean> {
  if (isAPIError(failure)) {
    return (
      failure.body?.code === 'INVALID_TOKEN' ||
      (failure.statusCode >= 300 && failure.statusCode < 400)
    );
  }
  if (!(failure instanceof Response) || failure.status !== 404) return false;
  try {
    const body: unknown = await failure.clone().json();
    return (
      typeof body === 'object' && body !== null && 'code' in body && body.code === 'INVALID_TOKEN'
    );
  } catch {
    return false;
  }
}

function withoutCookies(response: Response): Response {
  if (!response.headers.has('set-cookie')) return response;
  const headers = new Headers(response.headers);
  headers.delete('set-cookie');
  return new Response(response.body, {
    headers,
    status: response.status,
    statusText: response.statusText,
  });
}

export function createAuthMutationTransactions(prisma: PrismaClient) {
  const scope = new AsyncLocalStorage<MutationScope>();
  const client = new Proxy(prisma, {
    get(target, property) {
      const active = scope.getStore()?.client ?? target;
      const value: unknown = Reflect.get(active, property, active);
      const bound: unknown = typeof value === 'function' ? value.bind(active) : value;
      return bound;
    },
  });

  async function afterCommit(work: DeferredWork): Promise<void> {
    const active = scope.getStore();
    if (!active) return work();
    active.deferred.push(work);
  }

  async function runDeferred(deferred: readonly DeferredWork[]): Promise<void> {
    for (const work of deferred) {
      try {
        await work();
      } catch (err) {
        logger.error({ err }, 'Work after the commit of an auth mutation failed');
      }
    }
  }

  async function run<T>(work: () => Promise<T>, commitFailure?: CommitFailure): Promise<T> {
    if (scope.getStore()) return work();

    const deferred: DeferredWork[] = [];
    let rejected: { result: T } | undefined;
    try {
      const outcome = await prisma.$transaction(async (tx) =>
        scope.run({ client: tx, deferred }, async () => {
          let result: T;
          try {
            result = await work();
          } catch (err) {
            if (await commitFailure?.(err)) return { kind: 'failure' as const, error: err };
            throw err;
          }
          if (
            result instanceof Response &&
            result.status >= 400 &&
            !(await commitFailure?.(result))
          ) {
            rejected = { result: withoutCookies(result) as T };
            throw new RejectedAuthResponse();
          }
          return { kind: 'response' as const, result };
        }),
      );
      if (outcome.kind === 'failure') throw outcome.error;
      await runDeferred(deferred);
      return outcome.result;
    } catch (err) {
      if (err instanceof RejectedAuthResponse && rejected) return rejected.result;
      throw err;
    }
  }

  return { client, run, afterCommit };
}
