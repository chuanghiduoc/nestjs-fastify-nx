import type { prismaAdapter } from '@prisma/orm-better-auth';

type AdapterFactory = ReturnType<typeof prismaAdapter>;
type Adapter = ReturnType<AdapterFactory>;
type Clause = NonNullable<Parameters<Adapter['count']>[0]['where']>[number];

function asDates(value: Clause['value']): Clause['value'] {
  if (typeof value === 'string') return new Date(value);
  if (!Array.isArray(value)) return value;
  return value.map((entry) => new Date(entry)) as unknown as Clause['value'];
}

function withDates<Query extends { model: string; where?: Clause[] }>(query: Query): Query {
  if (query.model !== 'member' || !query.where) return query;
  const where = query.where.map((clause) =>
    clause.field === 'createdAt' ? { ...clause, value: asDates(clause.value) } : clause,
  );
  return { ...query, where };
}

export function readMemberDates(createAdapter: AdapterFactory): AdapterFactory {
  return (options) => {
    const adapter = createAdapter(options);
    const findMany: Adapter['findMany'] = adapter.findMany.bind(adapter);
    const count: Adapter['count'] = adapter.count.bind(adapter);
    adapter.findMany = (query) => findMany(withDates(query));
    adapter.count = (query) => count(withDates(query));
    return adapter;
  };
}
