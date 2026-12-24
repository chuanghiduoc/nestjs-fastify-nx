import {
  Inject,
  Injectable,
  Logger,
  Optional,
  OnApplicationShutdown,
  OnModuleInit,
} from '@nestjs/common';
import { PrismaClient } from '../generated/prisma/client';
import type { Prisma } from '../generated/prisma/client';
import { AsyncLocalStorage } from 'node:async_hooks';
import { PrismaPg } from '@prisma/adapter-pg';
import { ClsService } from 'nestjs-cls';
import { boolEnv, injectDatabasePassword, intEnv, isPostgresUuid } from '@nestjs-fastify-nx/shared';
import {
  DomainException,
  REQUEST_CONTEXT_KEYS,
  type RequestContextStore,
} from '@nestjs-fastify-nx/core';
import { ERROR_CODES, I18N_KEYS } from '@nestjs-fastify-nx/contracts';

const TENANT_SETTING = 'app.current_org_id';

// Derived from the $transaction overload to avoid importing @prisma/client/runtime internals.
export type TransactionClient = Parameters<PrismaClient['$transaction']>[0] extends (
  client: infer TX,
) => Promise<unknown>
  ? TX
  : never;

// Prisma's `$on('query', ...)` overload only narrows its callback to Prisma.QueryEvent when
// TypeScript can see the literal `log: [{ emit: 'event', level: 'query' }]` at the exact
// `new PrismaClient(...)` call site — a readonly field typed as the bare `PrismaClient` (this
// service constructs two, write + optional replica) loses that inference. This narrow
// structural cast is more reliable than fighting the generic across both instantiations.
interface PrismaQueryEventEmitter {
  $on(event: 'query', callback: (event: Prisma.QueryEvent) => void): void;
}

// Exported so the threshold decision is unit-testable without wiring a real Prisma event.
export function isSlowQuery(durationMs: number, thresholdMs: number): boolean {
  return durationMs > thresholdMs;
}

type TenantScope =
  { readonly kind: 'organization'; readonly organizationId: string } | { readonly kind: 'system' };

interface BoundTransaction {
  readonly client: TransactionClient;
  organizationId: string | null;
  binding?: Promise<void>;
}

function tenantContextRequired(): DomainException {
  return new DomainException({
    kind: 'forbidden',
    code: ERROR_CODES.ORGANIZATION_CONTEXT_REQUIRED,
    title: 'Organization context required',
    messageKey: I18N_KEYS.errors.auth.organization_context_required,
    violations: [
      {
        path: 'session.activeOrganizationId',
        code: ERROR_CODES.ORGANIZATION_CONTEXT_REQUIRED,
        message: 'Tenant-scoped database access requires an active organization',
        messageKey: I18N_KEYS.errors.auth.organization_context_required,
      },
    ],
  });
}

const UNANSWERED_QUERY_GRACE_MS = 5_000;
const TCP_KEEPALIVE_DELAY_MS = 10_000;

function buildPgAdapter(
  connectionString: string,
  options: {
    poolMax: number;
    poolMin: number;
    applicationName: string;
  },
): PrismaPg {
  const statementTimeoutMs = intEnv('DATABASE_STATEMENT_TIMEOUT_MS', 30_000);
  return new PrismaPg({
    connectionString,
    max: options.poolMax,
    min: options.poolMin,
    idleTimeoutMillis: intEnv('DATABASE_IDLE_TIMEOUT_MS', 10_000),
    connectionTimeoutMillis: intEnv('DATABASE_CONNECTION_TIMEOUT_MS', 5_000),
    statement_timeout: statementTimeoutMs,
    query_timeout: statementTimeoutMs && statementTimeoutMs + UNANSWERED_QUERY_GRACE_MS,
    keepAlive: true,
    keepAliveInitialDelayMillis: TCP_KEEPALIVE_DELAY_MS,
    application_name: options.applicationName,
  });
}

// Better Auth and outbox relay must use `db` (primary) — replica lag surfaces as 401 immediately after sign-in.
@Injectable()
export class PrismaService implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(PrismaService.name);
  private readonly _writeClient: PrismaClient;
  private readonly _readClient: PrismaClient;
  private readonly _hasReplica: boolean;
  private readonly transactionContext = new AsyncLocalStorage<BoundTransaction>();
  private readonly readTransactionContext = new AsyncLocalStorage<BoundTransaction>();
  private readonly tenantScope = new AsyncLocalStorage<TenantScope>();

  constructor(
    @Optional()
    @Inject(ClsService)
    private readonly cls?: ClsService<RequestContextStore>,
  ) {
    const passwordFile = process.env['DB_PASSWORD_FILE'];
    const writeUrl = injectDatabasePassword(process.env['DATABASE_URL'], passwordFile);
    if (!writeUrl) throw new Error('DATABASE_URL is required');

    const appName = process.env['DATABASE_APPLICATION_NAME'] ?? 'nestjs-fastify-api';
    const slowQueryThresholdMs = intEnv('DATABASE_SLOW_QUERY_MS', 200);

    this._writeClient = new PrismaClient({
      adapter: buildPgAdapter(writeUrl, {
        poolMax: intEnv('DATABASE_POOL_MAX', 20),
        poolMin: intEnv('DATABASE_POOL_MIN', 0),
        applicationName: `${appName}-write`,
      }),
      log: [{ emit: 'event', level: 'query' }],
      transactionOptions: {
        maxWait: intEnv('DATABASE_TX_MAX_WAIT_MS', 10_000),
        timeout: intEnv('DATABASE_TX_TIMEOUT_MS', 30_000),
      },
    });

    const replicaUrl = injectDatabasePassword(
      process.env['DATABASE_REPLICA_URL']?.trim(),
      passwordFile,
    );
    this._hasReplica = !!replicaUrl;

    if (this._hasReplica) {
      this._readClient = new PrismaClient({
        adapter: buildPgAdapter(replicaUrl as string, {
          poolMax: intEnv('DATABASE_REPLICA_POOL_MAX', 10),
          poolMin: 0,
          applicationName: `${appName}-read`,
        }),
        log: [{ emit: 'event', level: 'query' }],
        transactionOptions: {
          maxWait: intEnv('DATABASE_TX_MAX_WAIT_MS', 10_000),
          timeout: intEnv('DATABASE_TX_TIMEOUT_MS', 30_000),
        },
      });
      this.logger.log('Read replica enabled via DATABASE_REPLICA_URL');
    } else {
      this._readClient = this._writeClient;
    }

    const clients = new Set([this._writeClient, this._readClient]);
    clients.forEach((client) => this.registerSlowQueryLogger(client, slowQueryThresholdMs));
    if (this.resolveQueryLogging()) clients.forEach((client) => this.registerQueryDebugger(client));
  }

  // DATABASE_LOG_QUERIES turns on a full per-query debug log — including `params` — for local
  // debugging. Forced off in production regardless of the flag: `params` is the serialized argument
  // values and can carry PII/secrets, so it must never reach a production log.
  private resolveQueryLogging(): boolean {
    const requested = boolEnv('DATABASE_LOG_QUERIES');
    if (!requested) return false;
    if (process.env['NODE_ENV'] === 'production') {
      this.logger.warn(
        'DATABASE_LOG_QUERIES is ignored in production — query params must never be logged there',
      );
      return false;
    }
    this.logger.warn(
      'DATABASE_LOG_QUERIES enabled — every query, including params, is logged at debug level. ' +
        'Development only; never enable in production.',
    );
    return true;
  }

  // Always runs: template + duration only, never params — safe for production.
  private registerSlowQueryLogger(client: PrismaClient, thresholdMs: number): void {
    (client as unknown as PrismaQueryEventEmitter).$on('query', (event) => {
      if (!isSlowQuery(event.duration, thresholdMs)) return;
      this.logger.warn(
        { durationMs: event.duration, query: event.query },
        'Slow database query detected',
      );
    });
  }

  // Carries params. resolveQueryLogging() already guaranteed that this is dev-only.
  private registerQueryDebugger(client: PrismaClient): void {
    (client as unknown as PrismaQueryEventEmitter).$on('query', (event) => {
      this.logger.debug(
        { durationMs: event.duration, query: event.query, params: event.params },
        'Database query',
      );
    });
  }

  get db(): PrismaClient {
    return this._writeClient;
  }

  get dbRead(): PrismaClient {
    return this._readClient;
  }

  get hasReplica(): boolean {
    return this._hasReplica;
  }

  get currentTransaction(): TransactionClient | undefined {
    return this.transactionContext.getStore()?.client;
  }

  get currentReadTransaction(): TransactionClient | undefined {
    return this.readTransactionContext.getStore()?.client;
  }

  writeTarget(): TransactionClient {
    return this.currentTransaction ?? this.db;
  }

  readTarget(): TransactionClient {
    return this.currentTransaction ?? this.currentReadTransaction ?? this.dbRead;
  }

  get hasTenantContext(): boolean {
    return this.organizationId !== undefined;
  }

  get organizationId(): string | undefined {
    return this.resolveOrganizationId();
  }

  async runInOrganization<R>(organizationId: string, fn: () => Promise<R>): Promise<R> {
    if (!isPostgresUuid(organizationId)) {
      throw new Error('A tenant scope requires a valid organization id');
    }
    return this.tenantScope.run({ kind: 'organization', organizationId }, fn);
  }

  async runAsSystem<R>(fn: () => Promise<R>): Promise<R> {
    return this.tenantScope.run({ kind: 'system' }, fn);
  }

  private resolveScope(): TenantScope | undefined {
    const declared = this.tenantScope.getStore();
    if (declared) return declared;
    if (!this.cls?.isActive()) return undefined;
    const organizationId = this.cls.get(REQUEST_CONTEXT_KEYS.organizationId);
    return organizationId ? { kind: 'organization', organizationId } : undefined;
  }

  private resolveOrganizationId(): string | undefined {
    const scope = this.resolveScope();
    return scope?.kind === 'organization' ? scope.organizationId : undefined;
  }

  private async joinTransaction(active: BoundTransaction, organizationId: string): Promise<void> {
    if (active.organizationId === null) {
      active.organizationId = organizationId;
      active.binding = this.bindTenant(active.client, organizationId);
    }
    if (active.organizationId !== organizationId) {
      throw new Error('The active transaction is bound to another organization');
    }
    await active.binding;
  }

  private async bindTenant(client: TransactionClient, organizationId: string): Promise<void> {
    await client.$executeRaw`SELECT set_config(${TENANT_SETTING}, ${organizationId}, true)`;
  }

  // Always on primary — replicas can't coordinate interactive transactions (write serialization).
  async transaction<R>(
    fn: (client: TransactionClient) => Promise<R>,
    options?: { maxWait?: number; timeout?: number },
  ): Promise<R> {
    // Fail loud on nesting: a nested call would open a SECOND independent physical transaction on a
    // different pooled connection (no shared atomicity, and it can self-deadlock on rows the outer tx
    // locks). writeTarget() and runTenantScoped() join the open transaction instead.
    if (this.transactionContext.getStore()) {
      throw new Error(
        'Nested prisma.transaction() is not supported — writeTarget() and runTenantScoped() join the open transaction',
      );
    }
    const organizationId = this.resolveOrganizationId();
    return this._writeClient.$transaction(async (client) => {
      if (organizationId) await this.bindTenant(client, organizationId);
      const bound = { client, organizationId: organizationId ?? null };
      return this.transactionContext.run(bound, () => fn(client));
    }, options);
  }

  async withTenantContext<R>(
    fn: (client: TransactionClient) => Promise<R>,
    options?: { readOnly?: boolean; maxWait?: number; timeout?: number },
  ): Promise<R> {
    const organizationId = this.resolveOrganizationId();
    if (!organizationId) throw tenantContextRequired();

    const readOnly = options?.readOnly === true;
    const limits = { maxWait: options?.maxWait, timeout: options?.timeout };

    const active = readOnly
      ? (this.transactionContext.getStore() ?? this.readTransactionContext.getStore())
      : this.transactionContext.getStore();
    if (active) {
      await this.joinTransaction(active, organizationId);
      return fn(active.client);
    }

    if (!readOnly || !this._hasReplica) {
      return this.transaction(fn, limits);
    }

    return this._readClient.$transaction(async (client) => {
      await this.bindTenant(client, organizationId);
      return this.readTransactionContext.run({ client, organizationId }, () => fn(client));
    }, limits);
  }

  async runTenantScoped<R>(
    fn: (client: TransactionClient) => Promise<R>,
    options: { readOnly: boolean },
  ): Promise<R> {
    const scope = this.resolveScope();
    if (!scope) throw tenantContextRequired();
    if (scope.kind === 'organization') {
      return this.withTenantContext(fn, { readOnly: options.readOnly });
    }
    const ambient = options.readOnly
      ? (this.currentTransaction ?? this.currentReadTransaction)
      : this.currentTransaction;
    return fn(ambient ?? (options.readOnly ? this.dbRead : this.db));
  }

  async onModuleInit(): Promise<void> {
    try {
      await this._writeClient.$connect();
      if (this._hasReplica) await this._readClient.$connect();
      this.logger.log('Database connection established');
    } catch (err) {
      const clients = this._hasReplica
        ? [this._writeClient, this._readClient]
        : [this._writeClient];
      await Promise.allSettled(clients.map((client) => client.$disconnect()));
      this.logger.error({ err, replica: this._hasReplica }, 'Failed to connect to the database');
      throw err;
    }
  }

  async onApplicationShutdown(): Promise<void> {
    const clients = this._hasReplica ? [this._writeClient, this._readClient] : [this._writeClient];
    const results = await Promise.allSettled(clients.map((client) => client.$disconnect()));
    const failures = results.filter((result) => result.status === 'rejected');
    if (failures.length === 0) {
      this.logger.log('Database connection closed');
      return;
    }
    for (const failure of failures) {
      this.logger.error(
        { err: failure.reason as unknown },
        'Failed to disconnect a database client',
      );
    }
  }
}
