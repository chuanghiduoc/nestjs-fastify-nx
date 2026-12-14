import type { prismaAdapter } from 'better-auth/adapters/prisma';
import { withAuthActions } from './organization-access-control';

type AdapterFactory = ReturnType<typeof prismaAdapter>;
type Adapter = ReturnType<AdapterFactory>;

interface StoredRole {
  permission: string;
}

function isStoredRole(row: unknown): row is StoredRole {
  return (
    typeof row === 'object' &&
    row !== null &&
    'permission' in row &&
    typeof row.permission === 'string'
  );
}

function translated<Row>(row: Row): Row {
  if (!isStoredRole(row)) return row;
  const statements = JSON.parse(row.permission) as Record<string, string[]>;
  return { ...row, permission: JSON.stringify(withAuthActions(statements)) };
}

export function translateCustomRoles(createAdapter: AdapterFactory): AdapterFactory {
  return (options) => {
    const adapter = createAdapter(options);
    const findMany: Adapter['findMany'] = adapter.findMany.bind(adapter);
    adapter.findMany = async <T>(query: Parameters<Adapter['findMany']>[0]) => {
      const rows = await findMany<T>(query);
      return query.model === 'organizationRole' ? rows.map(translated) : rows;
    };
    return adapter;
  };
}
