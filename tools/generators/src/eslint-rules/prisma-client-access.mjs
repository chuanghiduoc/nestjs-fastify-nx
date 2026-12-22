import {
  RAW_METHODS,
  accessorOf,
  delegateNameOf,
  memberName,
  propertyKeyName,
  rawSqlTables,
  rawSqlText,
  typesOf,
} from './prisma-access.mjs';
import {
  assertTenantTablesAreProtected,
  loadPrismaSchema,
  loadTenantTables,
} from './prisma-schema.mjs';
import { TABLES_WITHOUT_RLS } from './table-ownership.map.mjs';

const RAW_CLIENTS = new Set(['db', 'dbRead']);
const CLIENT_OWNER = 'infra/database';
const LIBRARY_WITH_ITS_OWN_TRANSACTIONS = 'createBetterAuth';
const TENANT_SCOPES = new Set(['runTenantScoped', 'withTenantContext']);

const models = loadPrismaSchema();
const tenantTables = loadTenantTables();
assertTenantTablesAreProtected(models, tenantTables, TABLES_WITHOUT_RLS);
const tenantTableByDelegate = new Map(
  [...models]
    .filter(([, { table }]) => tenantTables.has(table))
    .map(([model, { table }]) => [delegateNameOf(model), table]),
);

function isHandedToBetterAuth(node) {
  const call = node.parent;
  return (
    call?.type === 'CallExpression' &&
    call.callee.name === LIBRARY_WITH_ITS_OWN_TRANSACTIONS &&
    call.arguments.includes(node)
  );
}

function variableOf(sourceCode, identifier) {
  for (let scope = sourceCode.getScope(identifier); scope; scope = scope.upper) {
    const variable = scope.set.get(identifier.name);
    if (variable) return variable;
  }
  return undefined;
}

function isClientOfTenantScope(sourceCode, receiver) {
  if (receiver.type !== 'Identifier') return false;
  const definition = variableOf(sourceCode, receiver)?.defs[0];
  if (definition?.type !== 'Parameter') return false;
  const call = definition.node.parent;
  return (
    call?.type === 'CallExpression' &&
    call.callee.type === 'MemberExpression' &&
    TENANT_SCOPES.has(memberName(call.callee))
  );
}

const messages = {
  rawClient:
    'The raw client ignores the active transaction. Use writeTarget(), readTarget() or runTenantScoped().',
  unscopedTenantTable:
    'Table "{{table}}" has row-level security. Without a tenant scope a query returns no row and no error. Use the client that runTenantScoped() passes to its callback.',
};

export default {
  meta: { type: 'problem', schema: [], messages },
  create(context) {
    const { sourceCode } = context;
    const ownsTheClient = accessorOf(context.filename) === CLIENT_OWNER;
    const { isPrismaClient } = typesOf(context, 'prisma-client-access');

    function checkRawClient(name, node) {
      if (ownsTheClient || !RAW_CLIENTS.has(name) || isHandedToBetterAuth(node)) return;
      if (isPrismaClient(node)) context.report({ node, messageId: 'rawClient' });
    }

    function checkTenantTable(node, table) {
      if (!isPrismaClient(node.object) || isClientOfTenantScope(sourceCode, node.object)) return;
      context.report({ node, messageId: 'unscopedTenantTable', data: { table } });
    }

    return {
      MemberExpression(node) {
        const name = memberName(node);
        checkRawClient(name, node);
        const table = tenantTableByDelegate.get(name);
        if (table) checkTenantTable(node, table);
        const rawMode = RAW_METHODS.get(name);
        if (!rawMode) return;
        for (const rawTable of rawSqlTables(rawSqlText(node), rawMode).keys()) {
          if (tenantTables.has(rawTable)) checkTenantTable(node, rawTable);
        }
      },
      'ObjectPattern > Property'(node) {
        checkRawClient(propertyKeyName(node), node.value);
      },
    };
  },
};
