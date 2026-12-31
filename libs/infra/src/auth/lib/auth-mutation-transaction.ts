import { AsyncLocalStorage } from 'node:async_hooks';
import { Logger } from '@nestjs/common';
import { isAPIError } from 'better-auth/api';
import {
  bindTransactionActor,
  type DatabaseQueries,
  type PrismaClient,
  type TransactionClient,
} from '@nestjs-fastify-nx/infra/database';

class RejectedAuthResponse extends Error {
  constructor(readonly response: Response) {
    super();
  }
}

type AuthMutation = 'deletion' | 'organization';
type DeferredWork = () => Promise<void>;

interface MutationScope {
  readonly client: TransactionClient;
  readonly deferred: DeferredWork[];
}

const ORGANIZATION_MUTATIONS = [
  '/organization/accept-invitation',
  '/organization/create',
  '/organization/create-role',
  '/organization/create-team',
  '/organization/delete-role',
  '/organization/invite-member',
  '/organization/leave',
  '/organization/remove-member',
  '/organization/remove-team',
  '/organization/update-member-role',
  '/organization/update-role',
  '/organization/update-team',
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

type Settlement<T> =
  | { readonly kind: 'failure'; readonly error: unknown }
  | { readonly kind: 'response'; readonly result: T };

async function settle<T>(
  work: () => Promise<T>,
  commitFailure?: CommitFailure,
): Promise<Settlement<T>> {
  let result: T;
  try {
    result = await work();
  } catch (err) {
    if (await commitFailure?.(err)) return { kind: 'failure', error: err };
    throw err;
  }
  if (result instanceof Response && result.status >= 400 && !(await commitFailure?.(result))) {
    throw new RejectedAuthResponse(withoutCookies(result));
  }
  return { kind: 'response', result };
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

export type AuthDatabase = DatabaseQueries & Pick<PrismaClient, 'contract'>;

function scopedClient(prisma: PrismaClient, scope: AsyncLocalStorage<MutationScope>): AuthDatabase {
  const active = (): DatabaseQueries => scope.getStore()?.client ?? prisma;
  const orm = new Proxy(prisma.orm, {
    get: (_target, namespace) => Reflect.get(active().orm, namespace) as unknown,
  });
  return {
    contract: prisma.contract,
    sql: prisma.sql,
    raw: prisma.raw,
    orm,
    toSql: (plan) => prisma.toSql(plan),
    fragment: prisma.fragment.bind(prisma),
    query: ((...args: Parameters<DatabaseQueries['query']>) =>
      active().query(...args)) as DatabaseQueries['query'],
    execute: (...args) => active().execute(...args),
    prepare: prisma.prepare.bind(prisma),
  };
}

export function createAuthMutationTransactions(prisma: PrismaClient) {
  const scope = new AsyncLocalStorage<MutationScope>();

  async function afterCommit(work: DeferredWork): Promise<void> {
    const active = scope.getStore();
    if (!active) return work();
    active.deferred.push(work);
  }

  async function recordActor(userId: string): Promise<void> {
    const active = scope.getStore();
    if (active) await bindTransactionActor(active.client, userId);
  }

  async function run<T>(work: () => Promise<T>, commitFailure?: CommitFailure): Promise<T> {
    if (scope.getStore()) return work();

    const deferred: DeferredWork[] = [];
    try {
      const outcome = await prisma.transaction((tx) =>
        scope.run({ client: tx, deferred }, () => settle(work, commitFailure)),
      );
      if (outcome.kind === 'failure') throw outcome.error;
      await runDeferred(deferred);
      return outcome.result;
    } catch (err) {
      if (err instanceof RejectedAuthResponse) return err.response as T;
      throw err;
    }
  }

  return { client: scopedClient(prisma, scope), run, afterCommit, recordActor };
}
