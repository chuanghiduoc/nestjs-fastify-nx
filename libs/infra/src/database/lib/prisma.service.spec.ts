import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { rawSqlStub, type StubbedStatement } from '@nestjs-fastify-nx/testing';
import { PrismaService } from './prisma.service';

function stubDatabase(svc: PrismaService, target: 'primary' | 'replica') {
  const bind = vi.fn<(statement: StubbedStatement) => Promise<unknown>>().mockResolvedValue({});
  const client = { raw: rawSqlStub(), execute: bind };
  const transaction = vi
    .fn()
    .mockImplementation((fn: (tx: typeof client) => Promise<unknown>) => fn(client));
  const connect = vi.fn().mockResolvedValue(undefined);
  const close = vi.fn().mockResolvedValue(undefined);
  Object.assign(svc, { [target]: { client: { transaction, connect }, close } });
  return { bind, transaction, client, connect, close };
}

function boundOrganizations(bind: ReturnType<typeof stubDatabase>['bind']): unknown[] {
  return bind.mock.calls.map(([{ params }]) => params[1]);
}

/**
 * Unit tests for the two-client design in PrismaService.
 * These run without a real database — only the structural property is tested:
 * dbRead aliases to db when no replica URL is set, and diverges when
 * DATABASE_REPLICA_URL is provided. The constructor makes no network call before
 * connect().
 */
describe('PrismaService — client aliasing', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv };
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it('dbRead aliases to db when DATABASE_REPLICA_URL is unset', () => {
    process.env['DATABASE_URL'] = 'postgresql://test:test@localhost:5432/test';
    delete process.env['DATABASE_REPLICA_URL'];

    const svc = new PrismaService();

    // Both getters must return the same object reference — no second client created.
    expect(svc.dbRead).toBe(svc.db);
    expect(svc.hasReplica).toBe(false);
  });

  it('dbRead is a distinct client when DATABASE_REPLICA_URL is set', () => {
    process.env['DATABASE_URL'] = 'postgresql://test:test@localhost:5432/test';
    process.env['DATABASE_REPLICA_URL'] = 'postgresql://test:test@replica:5432/test';

    const svc = new PrismaService();

    expect(svc.dbRead).not.toBe(svc.db);
    expect(svc.hasReplica).toBe(true);
  });

  it('throws when DATABASE_URL is missing', () => {
    delete process.env['DATABASE_URL'];

    expect(() => new PrismaService()).toThrow('DATABASE_URL is required');
  });

  it('dbRead aliases to db when DATABASE_REPLICA_URL is an empty string', () => {
    process.env['DATABASE_URL'] = 'postgresql://test:test@localhost:5432/test';
    // dotenv loads KEY= as "" which is not undefined — trim() must reduce it to falsy.
    process.env['DATABASE_REPLICA_URL'] = '';

    const svc = new PrismaService();

    expect(svc.dbRead).toBe(svc.db);
    expect(svc.hasReplica).toBe(false);
  });
});

describe('PrismaService lifecycle cleanup', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = {
      ...originalEnv,
      DATABASE_URL: 'postgresql://test:test@localhost:5432/test',
      DATABASE_REPLICA_URL: 'postgresql://test:test@replica:5432/test',
    };
  });

  afterEach(() => {
    process.env = originalEnv;
    vi.restoreAllMocks();
  });

  it('closes both databases when the replica does not answer during startup', async () => {
    const svc = new PrismaService();
    const primary = stubDatabase(svc, 'primary');
    const replica = stubDatabase(svc, 'replica');
    const failure = new Error('replica unavailable');
    replica.connect.mockRejectedValue(failure);

    await expect(svc.onModuleInit()).rejects.toBe(failure);
    expect(primary.close).toHaveBeenCalledOnce();
    expect(replica.close).toHaveBeenCalledOnce();
  });

  it('closes the replica even when the primary fails to close', async () => {
    const svc = new PrismaService();
    const primary = stubDatabase(svc, 'primary');
    const replica = stubDatabase(svc, 'replica');
    primary.close.mockRejectedValue(new Error('primary close failed'));

    await expect(svc.onApplicationShutdown()).resolves.toBeUndefined();
    expect(replica.close).toHaveBeenCalledOnce();
  });

  it('closes after the HTTP and WS servers are stopped, not on module destroy', () => {
    const svc = new PrismaService();

    expect(typeof svc.onApplicationShutdown).toBe('function');
    expect((svc as unknown as { onModuleDestroy?: unknown }).onModuleDestroy).toBeUndefined();
  });
});

describe('PrismaService transaction context', () => {
  it('exposes the transaction client only inside the matching async transaction', async () => {
    vi.stubEnv('DATABASE_URL', 'postgresql://test:test@localhost:5432/test');
    vi.stubEnv('DATABASE_REPLICA_URL', undefined);
    const svc = new PrismaService();
    const { client } = stubDatabase(svc, 'primary');

    expect(svc.currentTransaction).toBeUndefined();
    await svc.transaction(async () => {
      expect(svc.currentTransaction).toBe(client);
      await Promise.resolve();
      expect(svc.currentTransaction).toBe(client);
    });
    expect(svc.currentTransaction).toBeUndefined();
    vi.unstubAllEnvs();
  });
});

describe('PrismaService — tenant context', () => {
  const originalEnv = process.env;
  const ORG_ID = '019dd1a5-9235-70db-8d57-54ef90400001';
  const OTHER_ORG_ID = '019dd1a5-9235-70db-8d57-54ef90400002';

  beforeEach(() => {
    process.env = { ...originalEnv };
    process.env['DATABASE_URL'] = 'postgresql://test:test@localhost:5432/test';
  });

  afterEach(() => {
    process.env = originalEnv;
    vi.restoreAllMocks();
  });

  function clsStub(organizationId?: string) {
    return {
      isActive: () => true,
      get: (key: string) => (key === 'organizationId' ? organizationId : undefined),
    };
  }

  it('reports no tenant context when CLS is absent', () => {
    expect(new PrismaService().hasTenantContext).toBe(false);
  });

  it('reports no tenant context when CLS carries no organization', () => {
    const svc = new PrismaService(clsStub() as never);
    expect(svc.hasTenantContext).toBe(false);
  });

  // Fail closed: running unscoped would hand the caller another tenant's rows on any table whose
  // row-level security policy reads app.current_org_id.
  it('refuses tenant-scoped work when no organization is in context', async () => {
    const svc = new PrismaService(clsStub() as never);

    await expect(svc.withTenantContext(async () => 'never')).rejects.toMatchObject({
      code: 'organization_context_required',
    });
  });

  it('binds the organization before running the callback', async () => {
    const svc = new PrismaService(clsStub(ORG_ID) as never);
    const { bind } = stubDatabase(svc, 'primary');

    const order: string[] = [];
    bind.mockImplementation(async () => {
      order.push('bind');
      return 1;
    });

    await svc.withTenantContext(async () => {
      order.push('callback');
    });

    expect(order).toEqual(['bind', 'callback']);
    expect(bind).toHaveBeenCalledTimes(1);
  });

  it('exposes the transaction client through currentTransaction while it runs', async () => {
    const svc = new PrismaService(clsStub(ORG_ID) as never);
    const { client } = stubDatabase(svc, 'primary');

    await svc.withTenantContext(async () => {
      expect(svc.currentTransaction).toBe(client);
    });

    expect(svc.currentTransaction).toBeUndefined();
  });

  it('keeps a read-only unit of work off the primary when a replica exists', async () => {
    process.env['DATABASE_REPLICA_URL'] = 'postgresql://test:test@localhost:5433/test';
    const svc = new PrismaService(clsStub(ORG_ID) as never);
    const read = stubDatabase(svc, 'replica');
    const write = stubDatabase(svc, 'primary');

    await svc.withTenantContext(async () => undefined, { readOnly: true });

    expect(read.transaction).toHaveBeenCalledTimes(1);
    expect(write.transaction).not.toHaveBeenCalled();
  });

  it('sends a read-only unit of work to the primary when no replica is configured', async () => {
    delete process.env['DATABASE_REPLICA_URL'];
    const svc = new PrismaService(clsStub(ORG_ID) as never);
    const write = stubDatabase(svc, 'primary');

    await svc.withTenantContext(async () => undefined, { readOnly: true });

    expect(write.transaction).toHaveBeenCalledTimes(1);
  });

  // A write must never join the replica transaction a surrounding read opened, or it would run
  // against a read-only standby.
  it('does not reuse an open read transaction for write work', async () => {
    process.env['DATABASE_REPLICA_URL'] = 'postgresql://test:test@localhost:5433/test';
    const svc = new PrismaService(clsStub(ORG_ID) as never);
    const read = stubDatabase(svc, 'replica');
    const write = stubDatabase(svc, 'primary');

    await svc.withTenantContext(
      async () => {
        await svc.withTenantContext(async () => undefined);
      },
      { readOnly: true },
    );

    expect(read.transaction).toHaveBeenCalledTimes(1);
    expect(write.transaction).toHaveBeenCalledTimes(1);
  });

  it('binds the organization on a plain transaction when one is in context', async () => {
    const svc = new PrismaService(clsStub(ORG_ID) as never);
    const { bind } = stubDatabase(svc, 'primary');

    await svc.transaction(async () => undefined);

    expect(bind).toHaveBeenCalledTimes(1);
  });

  it('leaves a plain transaction unbound for system work with no organization', async () => {
    const svc = new PrismaService(clsStub() as never);
    const { bind } = stubDatabase(svc, 'primary');

    await svc.transaction(async () => undefined);

    expect(bind).not.toHaveBeenCalled();
  });

  describe('runTenantScoped', () => {
    it('joins the ambient write transaction without opening another one', async () => {
      const svc = new PrismaService(clsStub(ORG_ID) as never);
      const { client, transaction } = stubDatabase(svc, 'primary');

      const seen = await svc.transaction(() =>
        svc.runTenantScoped(async (target) => target, { readOnly: false }),
      );

      expect(seen).toBe(client);
      expect(transaction).toHaveBeenCalledTimes(1);
    });

    it('joins an ambient read transaction only for read work', async () => {
      process.env['DATABASE_REPLICA_URL'] = 'postgresql://test:test@localhost:5433/test';
      const svc = new PrismaService(clsStub(ORG_ID) as never);
      const read = stubDatabase(svc, 'replica');
      const write = stubDatabase(svc, 'primary');

      const seen = await svc.withTenantContext(
        async () => ({
          forRead: await svc.runTenantScoped(async (target) => target, { readOnly: true }),
          forWrite: await svc.runTenantScoped(async (target) => target, { readOnly: false }),
        }),
        { readOnly: true },
      );

      expect(seen.forRead).toBe(read.client);
      expect(seen.forWrite).toBe(write.client);
      expect(read.transaction).toHaveBeenCalledTimes(1);
      expect(write.transaction).toHaveBeenCalledTimes(1);
    });

    it('refuses work when neither an organization nor a system scope is declared', async () => {
      const svc = new PrismaService(clsStub() as never);
      const { transaction } = stubDatabase(svc, 'primary');
      const work = vi.fn();

      await expect(svc.runTenantScoped(work, { readOnly: false })).rejects.toMatchObject({
        code: 'organization_context_required',
      });
      expect(work).not.toHaveBeenCalled();
      expect(transaction).not.toHaveBeenCalled();
    });

    it('refuses undeclared work inside a transaction that no organization owns', async () => {
      const svc = new PrismaService(clsStub() as never);
      stubDatabase(svc, 'primary');
      const work = vi.fn();

      await expect(
        svc.transaction(() => svc.runTenantScoped(work, { readOnly: false })),
      ).rejects.toMatchObject({ code: 'organization_context_required' });
      expect(work).not.toHaveBeenCalled();
    });

    it('runs declared system work on the plain primary client', async () => {
      const svc = new PrismaService(clsStub() as never);
      const { transaction } = stubDatabase(svc, 'primary');

      const seen = await svc.runAsSystem(() =>
        svc.runTenantScoped(async (target) => target, { readOnly: false }),
      );

      expect(seen).toBe(svc.db);
      expect(transaction).not.toHaveBeenCalled();
    });

    it('runs declared system reads on the plain replica client', async () => {
      process.env['DATABASE_REPLICA_URL'] = 'postgresql://test:test@localhost:5433/test';
      const svc = new PrismaService();
      const { transaction } = stubDatabase(svc, 'replica');

      const seen = await svc.runAsSystem(() =>
        svc.runTenantScoped(async (target) => target, { readOnly: true }),
      );

      expect(seen).toBe(svc.dbRead);
      expect(transaction).not.toHaveBeenCalled();
    });

    it('runs declared system work on the ambient transaction', async () => {
      const svc = new PrismaService(clsStub() as never);
      const { client, bind } = stubDatabase(svc, 'primary');

      const seen = await svc.transaction(() =>
        svc.runAsSystem(() => svc.runTenantScoped(async (target) => target, { readOnly: false })),
      );

      expect(seen).toBe(client);
      expect(bind).not.toHaveBeenCalled();
    });

    it('lets a declared system scope override the organization of the request', async () => {
      const svc = new PrismaService(clsStub(ORG_ID) as never);
      const { bind, transaction } = stubDatabase(svc, 'primary');

      const seen = await svc.runAsSystem(() =>
        svc.runTenantScoped(async (target) => target, { readOnly: false }),
      );

      expect(seen).toBe(svc.db);
      expect(transaction).not.toHaveBeenCalled();
      expect(bind).not.toHaveBeenCalled();
    });

    it('binds the organization given to runInOrganization when the request carries none', async () => {
      const svc = new PrismaService(clsStub() as never);
      const { client, bind } = stubDatabase(svc, 'primary');

      const seen = await svc.runInOrganization(ORG_ID, () =>
        svc.runTenantScoped(async (target) => target, { readOnly: false }),
      );

      expect(seen).toBe(client);
      expect(boundOrganizations(bind)).toEqual([ORG_ID]);
    });

    it('prefers the organization given to runInOrganization over the organization of the request', async () => {
      const svc = new PrismaService(clsStub(ORG_ID) as never);
      const { bind } = stubDatabase(svc, 'primary');

      await svc.runInOrganization(OTHER_ORG_ID, () =>
        svc.runTenantScoped(async () => undefined, { readOnly: false }),
      );

      expect(boundOrganizations(bind)).toEqual([OTHER_ORG_ID]);
    });

    it('keeps the scopes of units of work that run at the same time apart', async () => {
      const svc = new PrismaService();
      const { bind } = stubDatabase(svc, 'primary');
      const scoped = (organizationId: string) =>
        svc.runInOrganization(organizationId, async () => {
          await Promise.resolve();
          await svc.runTenantScoped(async () => undefined, { readOnly: false });
        });

      await Promise.all([scoped(ORG_ID), scoped(OTHER_ORG_ID), scoped(ORG_ID)]);

      expect(boundOrganizations(bind)).toEqual([ORG_ID, OTHER_ORG_ID, ORG_ID]);
    });

    it('binds a transaction that no organization owns once and then reuses it', async () => {
      const svc = new PrismaService(clsStub() as never);
      const { bind, transaction } = stubDatabase(svc, 'primary');

      await svc.transaction(() =>
        svc.runInOrganization(ORG_ID, async () => {
          await svc.runTenantScoped(async () => undefined, { readOnly: false });
          await svc.runTenantScoped(async () => undefined, { readOnly: false });
        }),
      );

      expect(transaction).toHaveBeenCalledTimes(1);
      expect(boundOrganizations(bind)).toEqual([ORG_ID]);
    });

    it('refuses to run work of one organization in the transaction of another', async () => {
      const svc = new PrismaService(clsStub(ORG_ID) as never);
      stubDatabase(svc, 'primary');
      const work = vi.fn();

      await expect(
        svc.transaction(() =>
          svc.runInOrganization(OTHER_ORG_ID, () => svc.runTenantScoped(work, { readOnly: false })),
        ),
      ).rejects.toThrow(/another organization/);
      expect(work).not.toHaveBeenCalled();
    });

    it.each(['', 'not-a-uuid', '019dd1a5-9235-70db-8d57-54ef9040000'])(
      'rejects %j as the organization of a scope',
      async (organizationId) => {
        const svc = new PrismaService();
        const work = vi.fn();

        await expect(svc.runInOrganization(organizationId, work)).rejects.toThrow(
          /organization id/,
        );
        expect(work).not.toHaveBeenCalled();
      },
    );

    it('opens a tenant-bound transaction when an organization is in context', async () => {
      const svc = new PrismaService(clsStub(ORG_ID) as never);
      const { client, bind } = stubDatabase(svc, 'primary');

      const seen = await svc.runTenantScoped(async (target) => target, { readOnly: false });

      expect(seen).toBe(client);
      expect(bind).toHaveBeenCalledTimes(1);
    });

    it('keeps tenant-bound read work on the replica when one exists', async () => {
      process.env['DATABASE_REPLICA_URL'] = 'postgresql://test:test@localhost:5433/test';
      const svc = new PrismaService(clsStub(ORG_ID) as never);
      const read = stubDatabase(svc, 'replica');
      const write = stubDatabase(svc, 'primary');

      const seen = await svc.runTenantScoped(async (target) => target, { readOnly: true });

      expect(seen).toBe(read.client);
      expect(read.bind).toHaveBeenCalledTimes(1);
      expect(write.transaction).not.toHaveBeenCalled();
    });
  });
});
