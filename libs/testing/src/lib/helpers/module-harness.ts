import type { InjectionToken, ModuleMetadata, Type } from '@nestjs/common';
import { CommandBus, CqrsModule, QueryBus, type Command, type Query } from '@nestjs/cqrs';
import { Test, type TestingModule } from '@nestjs/testing';
import { ClsModule, ClsService } from 'nestjs-cls';
import { REQUEST_CONTEXT_KEYS } from '@nestjs-fastify-nx/core';
import { Pool, type QueryResultRow } from 'pg';
import { truncateAll } from './database-cleaner';
import { startBehindLock, untilLockWaits } from './lock-race';
import { readReportedEvents, type ReportedEvent } from './reported-events';
import { apiRoleUrl, schedulerRoleUrl, workerRoleUrl } from './runtime-roles';
import { createMigratedTestDatabase } from './test-database';

const ADMIN_POOL_MAX = 3;

const ROLE_URLS = { api: apiRoleUrl, worker: workerRoleUrl, scheduler: schedulerRoleUrl } as const;

export interface HarnessPrisma {
  onModuleInit(): Promise<void>;
  onApplicationShutdown(): Promise<void>;
  runAsSystem<R>(run: () => Promise<R>): Promise<R>;
  transaction<R>(run: () => Promise<R>): Promise<R>;
}

export interface ProviderOverride {
  readonly provide: InjectionToken;
  readonly useValue: unknown;
}

export interface StoredUser {
  readonly id: string;
  readonly email: string;
  readonly name: string;
}

export interface ModuleHarnessOptions<TPrisma extends HarnessPrisma> {
  readonly imports: NonNullable<ModuleMetadata['imports']>;
  readonly prisma: Type<TPrisma>;
  readonly role?: keyof typeof ROLE_URLS;
  readonly replica?: 'stale';
  readonly overrides?: readonly ProviderOverride[];
}

export interface ModuleHarness<TPrisma extends HarnessPrisma> {
  readonly module: TestingModule;
  readonly owner: TPrisma;
  execute<R>(command: Command<R>): Promise<R>;
  query<R>(query: Query<R>): Promise<R>;
  inOrganization<R>(organizationId: string, run: () => Promise<R>): Promise<R>;
  asUser<R>(userId: string, run: () => Promise<R>): Promise<R>;
  asSystem<R>(run: () => Promise<R>): Promise<R>;
  loseRaceTo<R>(winner: () => Promise<unknown>, run: () => Promise<R>): Promise<R>;
  sql<R extends QueryResultRow>(text: string, values?: unknown[]): Promise<R[]>;
  storeUser(user: StoredUser): Promise<void>;
  untilLockWaits(count: number): Promise<void>;
  reportedEvents(stream: string): Promise<ReportedEvent[]>;
  reset(): Promise<void>;
  close(): Promise<void>;
}

function setEnvironment(values: Readonly<Record<string, string | undefined>>): void {
  for (const [name, value] of Object.entries(values)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
}

async function connectedTo<R>(url: string, replicaUrl: string, run: () => Promise<R>): Promise<R> {
  const environment = {
    DATABASE_URL: url,
    DATABASE_REPLICA_URL: replicaUrl,
  };
  const previous = Object.fromEntries(
    Object.keys(environment).map((name) => [name, process.env[name]]),
  );
  setEnvironment(environment);
  try {
    return await run();
  } finally {
    setEnvironment(previous);
  }
}

function readOnlyReplicaOf(url: string): string {
  const replica = new URL(url);
  replica.searchParams.set('options', '-c default_transaction_read_only=on');
  return replica.toString();
}

async function connect<TPrisma extends HarnessPrisma>(prisma: Type<TPrisma>): Promise<TPrisma> {
  const client = new prisma();
  await client.onModuleInit();
  return client;
}

async function startModule<TPrisma extends HarnessPrisma>(
  options: ModuleHarnessOptions<TPrisma>,
): Promise<TestingModule> {
  const builder = Test.createTestingModule({
    imports: [ClsModule.forRoot({ global: true }), CqrsModule.forRoot(), ...options.imports],
  });
  for (const { provide, useValue } of options.overrides ?? []) {
    builder.overrideProvider(provide).useValue(useValue);
  }
  const module = await builder.compile();
  return module.init();
}

async function closeAll(steps: readonly (() => Promise<unknown>)[]): Promise<void> {
  const outcomes: PromiseSettledResult<unknown>[] = [];
  for (const step of steps) outcomes.push(...(await Promise.allSettled([step()])));
  const failure = outcomes.find((outcome) => outcome.status === 'rejected');
  if (failure) throw failure.reason;
}

async function insertUser(admin: Pool, { id, email, name }: StoredUser): Promise<void> {
  await admin.query(
    `INSERT INTO users (id, email, name, "updatedAt") VALUES ($1, $2, $3, now())
     ON CONFLICT (id) DO NOTHING`,
    [id, email, name],
  );
}

export async function createModuleHarness<TPrisma extends HarnessPrisma>(
  options: ModuleHarnessOptions<TPrisma>,
): Promise<ModuleHarness<TPrisma>> {
  const database = await createMigratedTestDatabase();
  const release: (() => Promise<unknown>)[] = [() => database.drop()];
  const admin = new Pool({ connectionString: database.url, max: ADMIN_POOL_MAX });
  release.unshift(() => admin.end());
  try {
    const owner = await connectedTo(database.url, '', () => connect(options.prisma));
    release.unshift(() => owner.onApplicationShutdown());
    const roleUrl = ROLE_URLS[options.role ?? 'api'];
    let replicaUrl = readOnlyReplicaOf(roleUrl(database.url));
    if (options.replica === 'stale') {
      const replica = await createMigratedTestDatabase();
      release.push(() => replica.drop());
      replicaUrl = roleUrl(replica.url);
    }
    const module = await connectedTo(roleUrl(database.url), replicaUrl, () => startModule(options));
    release.unshift(() => module.close());
    const cls = module.get(ClsService, { strict: false });

    return {
      module,
      owner,
      execute: (command) => module.get(CommandBus, { strict: false }).execute(command),
      query: (query) => module.get(QueryBus, { strict: false }).execute(query),
      inOrganization: (organizationId, run) =>
        cls.run(() => {
          cls.set(REQUEST_CONTEXT_KEYS.organizationId, organizationId);
          return run();
        }),
      asUser: (userId, run) =>
        cls.run(() => {
          cls.set(REQUEST_CONTEXT_KEYS.userId, userId);
          return run();
        }),
      asSystem: (run) => module.get(options.prisma, { strict: false }).runAsSystem(run),
      loseRaceTo: async (winner, run) => {
        const { outcome } = await owner.transaction(async () => {
          await winner();
          return startBehindLock(admin, run);
        });
        return outcome;
      },
      storeUser: (user) => insertUser(admin, user),
      untilLockWaits: (count) => untilLockWaits(admin, count),
      reportedEvents: (stream) => readReportedEvents(admin, stream),
      sql: async <R extends QueryResultRow>(text: string, values?: unknown[]) =>
        (await admin.query<R>(text, values)).rows,
      reset: () => truncateAll(admin),
      close: () => closeAll(release),
    };
  } catch (error) {
    await closeAll(release).catch(() => undefined);
    throw error;
  }
}
