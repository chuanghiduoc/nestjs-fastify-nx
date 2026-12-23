import { undeclaredEnvReads } from './env-reads.mjs';

const SCHEMA = 'apps/scheduler/src/config/env.validation.ts';
const SHARED_SHAPE = 'libs/shared/src/lib/env-schema.ts';
const READER = 'libs/modules/src/orders/purge-orders.ts';

describe('undeclaredEnvReads', () => {
  it('accepts a variable that an env schema or a shared shape validates', () => {
    const sources = new Map([
      [SCHEMA, '  ORDER_PURGE_DAYS: z.coerce.number(),'],
      ['libs/shared/src/lib/database-env-schema.ts', '    DATABASE_POOL_MAX: z.coerce.number(),'],
      [READER, "positiveIntEnv('ORDER_PURGE_DAYS', 90); intEnv('DATABASE_POOL_MAX', 20);"],
    ]);

    expect(undeclaredEnvReads(sources)).toEqual([]);
  });

  it.each(['intEnv', 'positiveIntEnv', 'boolEnv', 'stringEnv'])(
    'reports a read through %s',
    (reader) => {
      const sources = new Map([
        [SCHEMA, ''],
        [READER, `${reader}(\n  'ORDER_PURGE_DAYS',\n)`],
      ]);

      expect(undeclaredEnvReads(sources)).toEqual([
        `${READER}: ORDER_PURGE_DAYS is not in an env schema. A wrong value would silently use the default.`,
      ]);
    },
  );

  it.each([
    'intEnv("ORDER_PURGE_DAYS", 90)',
    'intEnv(`ORDER_PURGE_DAYS`, 90)',
    'config.get(`ORDER_PURGE_DAYS`)',
    "this.config.get('ORDER_PURGE_DAYS', 90)",
    "config.get<number>('ORDER_PURGE_DAYS')",
    "configService.getOrThrow<string>(\n  'ORDER_PURGE_DAYS',\n)",
    "process.env['ORDER_PURGE_DAYS']",
    'process.env["ORDER_PURGE_DAYS"]',
    'process.env.ORDER_PURGE_DAYS',
    'const { NODE_ENV, ORDER_PURGE_DAYS: days } = process.env;',
  ])('reports a direct read: %s', (code) => {
    const sources = new Map([
      [SHARED_SHAPE, "    NODE_ENV: z.string().default('development'),"],
      [READER, code],
    ]);

    expect(undeclaredEnvReads(sources)).toEqual([
      `${READER}: ORDER_PURGE_DAYS is not in an env schema. A wrong value would silently use the default.`,
    ]);
  });

  it('reports a direct read in a nested lib', () => {
    const reader = 'libs/composition/admin/src/lib/orders.ts';
    const sources = new Map([[reader, "process.env['ORDER_PURGE_DAYS'];"]]);

    expect(undeclaredEnvReads(sources)).toEqual([
      `${reader}: ORDER_PURGE_DAYS is not in an env schema. A wrong value would silently use the default.`,
    ]);
  });

  it('requires an app to declare the variable in its own schema', () => {
    const reader = 'apps/api/src/orders.ts';
    const sources = new Map([
      ['apps/api/src/config/env.validation.ts', ''],
      [SCHEMA, '  ORDER_PURGE_DAYS: z.coerce.number(),'],
      [reader, "process.env['ORDER_PURGE_DAYS'];"],
    ]);

    expect(undeclaredEnvReads(sources)).toEqual([
      `${reader}: ORDER_PURGE_DAYS is not in an env schema. A wrong value would silently use the default.`,
    ]);
  });

  it('does not check a direct read where no app schema runs', () => {
    const sources = new Map([
      [SCHEMA, ''],
      ['apps/migration/src/main.ts', "process.env['RUN_SEED'];"],
      ['libs/testing/src/lib/containers.ts', "process.env['TESTCONTAINERS_REUSE'];"],
      ['libs/api-client/src/lib/axios-instance.ts', "process.env['API_BASE_URL'];"],
      ['prisma/seed.mjs', "process.env['SEED_ADMIN_EMAIL'];"],
      ['libs/modules/stryker.config.mjs', 'process.env.MUTATION_CONTEXT;'],
    ]);

    expect(undeclaredEnvReads(sources)).toEqual([]);
  });

  it('does not check the environment that a spec builds', () => {
    const sources = new Map([
      ['libs/shared/src/lib/env-readers.spec.ts', "intEnv('ANY_NAME', 1);"],
    ]);

    expect(undeclaredEnvReads(sources)).toEqual([]);
  });
});
