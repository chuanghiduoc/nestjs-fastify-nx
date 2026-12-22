import { undeclaredEnvReads } from './env-reads.mjs';

const SCHEMA = 'apps/scheduler/src/config/env.validation.ts';
const SHARED_SHAPE = 'libs/shared/src/lib/env-schema.ts';
const READER = 'libs/modules/src/orders/purge-orders.ts';

describe('undeclaredEnvReads', () => {
  it('accepts a variable that an env schema or a shared shape validates', () => {
    const sources = new Map([
      [SCHEMA, '  ORDER_PURGE_DAYS: z.coerce.number(),'],
      [SHARED_SHAPE, '    DATABASE_POOL_MAX: z.coerce.number(),'],
      [READER, "positiveIntEnv('ORDER_PURGE_DAYS', 90); intEnv('DATABASE_POOL_MAX', 20);"],
    ]);

    expect(undeclaredEnvReads(sources)).toEqual([]);
  });

  it.each(['intEnv', 'positiveIntEnv', 'boolEnv'])('reports a read through %s', (reader) => {
    const sources = new Map([
      [SCHEMA, ''],
      [READER, `${reader}(\n  'ORDER_PURGE_DAYS',\n)`],
    ]);

    expect(undeclaredEnvReads(sources)).toEqual([
      `${READER}: ORDER_PURGE_DAYS is not in an env schema. A wrong value would silently use the default.`,
    ]);
  });

  it('does not check the environment that a spec builds', () => {
    const sources = new Map([
      ['libs/shared/src/lib/env-readers.spec.ts', "intEnv('ANY_NAME', 1);"],
    ]);

    expect(undeclaredEnvReads(sources)).toEqual([]);
  });
});
