import {
  Inject,
  Injectable,
  Logger,
  Optional,
  OnApplicationShutdown,
  OnModuleInit,
} from '@nestjs/common';
import { AsyncLocalStorage } from 'node:async_hooks';
import { ClsService } from 'nestjs-cls';
import { injectDatabasePassword, intEnv, isPostgresUuid } from '@nestjs-fastify-nx/shared';
import {
  DomainException,
  REQUEST_CONTEXT_KEYS,
  type RequestContextStore,
  type TransactionPort,
} from '@nestjs-fastify-nx/core';
import { ERROR_CODES, fieldProblem, I18N_KEYS } from '@nestjs-fastify-nx/contracts';
import { createDatabase, type Database } from './database-client';
import { queryLogging } from './query-logging';
import { ACTOR_SETTING } from './transaction-actor';
import type { DatabaseQueries, PrismaClient, TransactionClient } from './prisma-types';

const TENANT_SETTING = 'app.current_org_id';

type TenantScope =
  { readonly kind: 'organization'; readonly organizationId: string } | { readonly kind: 'system' };

interface BoundTransaction {
  readonly client: TransactionClient;
  organizationId?: string;
  binding?: Promise<void>;
}

function tenantContextRequired(): DomainException {
  return new DomainException({
    ...fieldProblem({
      kind: 'forbidden',
      code: ERROR_CODES.ORGANIZATION_CONTEXT_REQUIRED,
      messageKey: I18N_KEYS.errors.auth.organization_context_required,
      path: 'session.activeOrganizationId',
      message: 'Tenant-scoped database access requires an active organization',
    }),
    title: 'Organization context required',
  });
}

// Better Auth and outbox relay must use `db` (primary) — replica lag surfaces as 401 immediately after sign-in.
@Injectable()
export class PrismaService implements OnModuleInit, OnApplicationShutdown, TransactionPort {
  private readonly logger = new Logger(PrismaService.name);
  private readonly primary: Database;
  private readonly replica: Database | undefined;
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
    const middleware = queryLogging(this.logger);
    const log = {
      info: (event: unknown) => this.logger.log(event),
      warn: (event: unknown) => this.logger.warn(event),
      error: (event: unknown) => this.logger.error(event),
    };

    this.primary = createDatabase({
      url: writeUrl,
      poolMax: intEnv('DATABASE_POOL_MAX', 20),
      poolMin: intEnv('DATABASE_POOL_MIN', 0),
      applicationName: `${appName}-write`,
      middleware,
      log,
    });

    const replicaUrl = injectDatabasePassword(
      process.env['DATABASE_REPLICA_URL']?.trim(),
      passwordFile,
    );
    if (!replicaUrl) return;
    this.replica = createDatabase({
      url: replicaUrl,
      poolMax: intEnv('DATABASE_REPLICA_POOL_MAX', 10),
      poolMin: 0,
      applicationName: `${appName}-read`,
      middleware,
      log,
    });
    this.logger.log('Read replica enabled via DATABASE_REPLICA_URL');
  }

  get db(): PrismaClient {
    return this.primary.client;
  }

  get dbRead(): PrismaClient {
    return (this.replica ?? this.primary).client;
  }

  get hasReplica(): boolean {
    return this.replica !== undefined;
  }

  get currentTransaction(): TransactionClient | undefined {
    return this.transactionContext.getStore()?.client;
  }

  get currentReadTransaction(): TransactionClient | undefined {
    return this.readTransactionContext.getStore()?.client;
  }

  writeTarget(): DatabaseQueries {
    return this.currentTransaction ?? this.db;
  }

  readTarget(): DatabaseQueries {
    return this.currentTransaction ?? this.currentReadTransaction ?? this.dbRead;
  }

  get hasTenantContext(): boolean {
    return this.organizationId !== undefined;
  }

  get organizationId(): string | undefined {
    const scope = this.resolveScope();
    return scope?.kind === 'organization' ? scope.organizationId : undefined;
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

  private async joinTransaction(active: BoundTransaction, organizationId: string): Promise<void> {
    if (!active.organizationId) {
      active.organizationId = organizationId;
      active.binding = this.bindTenant(active.client, organizationId);
    }
    if (active.organizationId !== organizationId) {
      throw new Error('The active transaction is bound to another organization');
    }
    await active.binding;
  }

  private async bindTenant(client: TransactionClient, organizationId: string): Promise<void> {
    await client.execute(
      client.raw.sql`SELECT set_config(${TENANT_SETTING}, ${organizationId}, true)`
        .affectedCount()
        .build(),
    );
  }

  private async bindTenantAndActor(
    client: TransactionClient,
    organizationId = '',
    actorId = '',
  ): Promise<void> {
    if (!organizationId && !actorId) return;
    await client.execute(
      client.raw
        .sql`SELECT set_config(${TENANT_SETTING}, ${organizationId}, true), set_config(${ACTOR_SETTING}, ${actorId}, true)`
        .affectedCount()
        .build(),
    );
  }

  private get actorId(): string | undefined {
    return this.cls?.isActive() ? this.cls.get(REQUEST_CONTEXT_KEYS.userId) : undefined;
  }

  // Always on primary — replicas can't coordinate interactive transactions (write serialization).
  async transaction<R>(
    fn: (client: TransactionClient) => PromiseLike<R>,
    options?: { timeout?: number },
  ): Promise<R> {
    // Fail loud on nesting: a nested call would open a SECOND independent physical transaction on a
    // different pooled connection (no shared atomicity, and it can self-deadlock on rows the outer tx
    // locks). writeTarget() and runTenantScoped() join the open transaction instead.
    if (this.transactionContext.getStore()) {
      throw new Error(
        'Nested prisma.transaction() is not supported — writeTarget() and runTenantScoped() join the open transaction',
      );
    }
    const { organizationId, actorId } = this;
    return this.db.transaction(async (client) => {
      await this.bindTenantAndActor(client, organizationId, actorId);
      return this.transactionContext.run({ client, organizationId }, () => fn(client));
    }, options);
  }

  async withTenantContext<R>(
    fn: (client: TransactionClient) => PromiseLike<R>,
    options?: { readOnly?: boolean },
  ): Promise<R> {
    const { organizationId } = this;
    if (!organizationId) throw tenantContextRequired();

    const readOnly = options?.readOnly === true;
    const active =
      this.transactionContext.getStore() ??
      (readOnly ? this.readTransactionContext.getStore() : undefined);
    if (active) {
      await this.joinTransaction(active, organizationId);
      return fn(active.client);
    }

    if (!readOnly || !this.hasReplica) return this.transaction(fn);

    return this.dbRead.transaction(async (client) => {
      await this.bindTenant(client, organizationId);
      return this.readTransactionContext.run({ client, organizationId }, () => fn(client));
    });
  }

  async runTenantScoped<R>(
    fn: (client: DatabaseQueries) => PromiseLike<R>,
    options: { readOnly: boolean },
  ): Promise<R> {
    const scope = this.resolveScope();
    if (!scope) throw tenantContextRequired();
    if (scope.kind === 'organization') {
      return this.withTenantContext(fn, options);
    }
    return fn(options.readOnly ? this.readTarget() : this.writeTarget());
  }

  private get databases(): Database[] {
    return this.replica ? [this.primary, this.replica] : [this.primary];
  }

  async onModuleInit(): Promise<void> {
    try {
      for (const { client } of this.databases) await client.connect();
      this.logger.log('Database connection established');
    } catch (err) {
      await Promise.allSettled(this.databases.map((database) => database.close()));
      this.logger.error({ err, replica: this.hasReplica }, 'Failed to connect to the database');
      throw err;
    }
  }

  async onApplicationShutdown(): Promise<void> {
    const results = await Promise.allSettled(this.databases.map((database) => database.close()));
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
