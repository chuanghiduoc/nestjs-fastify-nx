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
import { createRelationFinder, findVariable } from './prisma-relations.mjs';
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
const modelByDelegate = new Map([...models.keys()].map((model) => [delegateNameOf(model), model]));

function isHandedToBetterAuth(node) {
  const call = node.parent;
  return (
    call?.type === 'CallExpression' &&
    call.callee.name === LIBRARY_WITH_ITS_OWN_TRANSACTIONS &&
    call.arguments.includes(node)
  );
}

function isCallbackOfTenantScope(node) {
  const call = node.parent;
  return (
    call?.type === 'CallExpression' &&
    call.callee.type === 'MemberExpression' &&
    TENANT_SCOPES.has(memberName(call.callee))
  );
}

function constantValueOf({ type, node, parent }) {
  const isConstant =
    type === 'Variable' && parent.kind === 'const' && node.id.type === 'Identifier';
  return isConstant ? node.init : undefined;
}

function isClientOfTenantScope(sourceCode, receiver) {
  const visited = new Set();
  let node = receiver;
  while (node?.type === 'Identifier') {
    const definition = findVariable(sourceCode.getScope(node), node.name)?.defs[0];
    if (!definition || visited.has(definition)) return false;
    if (definition.type === 'Parameter') return isCallbackOfTenantScope(definition.node);
    visited.add(definition);
    node = constantValueOf(definition);
  }
  return false;
}

const messages = {
  rawClient:
    'The raw client ignores the active transaction. Use writeTarget(), readTarget() or runTenantScoped().',
  unscopedTenantTable:
    'Table "{{table}}" has row-level security. Without a tenant scope a query returns no row and no error. Use the client that runTenantScoped() passes to its callback.',
  unresolvedTenantQuery:
    'Lint cannot read this value, and its type can reach table "{{table}}", which has row-level security. Write the object in the query, or use the client that runTenantScoped() passes to its callback.',
};

export default {
  meta: { type: 'problem', schema: [], messages },
  create(context) {
    const { sourceCode } = context;
    const ownsTheClient = accessorOf(context.filename) === CLIENT_OWNER;
    const types = typesOf(context, 'prisma-client-access');
    const { isPrismaClient } = types;
    const { relationsOfCall } = createRelationFinder({ models, sourceCode, types });

    function checkRawClient(name, node) {
      if (ownsTheClient || !RAW_CLIENTS.has(name) || isHandedToBetterAuth(node)) return;
      if (isPrismaClient(node)) context.report({ node, messageId: 'rawClient' });
    }

    function isUnscopedClient(node) {
      return isPrismaClient(node) && !isClientOfTenantScope(sourceCode, node);
    }

    function reportTenantTables(node, tables) {
      for (const table of new Set(tables)) {
        if (!tenantTables.has(table)) continue;
        context.report({ node, messageId: 'unscopedTenantTable', data: { table } });
      }
    }

    function reportUnresolved({ node, reachable }) {
      const table = reachable
        .map(({ target }) => models.get(target).table)
        .find((name) => tenantTables.has(name));
      if (table) context.report({ node, messageId: 'unresolvedTenantQuery', data: { table } });
    }

    function checkDelegate(node, model) {
      if (!isUnscopedClient(node.object)) return;
      const { relations, unresolved } = relationsOfCall(node);
      const reached = [model, ...relations.map(({ target }) => target)];
      reportTenantTables(
        node,
        reached.map((name) => models.get(name).table),
      );
      unresolved.forEach(reportUnresolved);
    }

    function checkDestructuredDelegate(property) {
      const model = modelByDelegate.get(propertyKeyName(property));
      const pattern = property.parent;
      if (!model || !isPrismaClient(pattern)) return;
      const { parent } = pattern;
      const isScoped =
        parent.type === 'VariableDeclarator'
          ? isClientOfTenantScope(sourceCode, parent.init)
          : isCallbackOfTenantScope(parent);
      if (!isScoped) reportTenantTables(property, [models.get(model).table]);
    }

    return {
      MemberExpression(node) {
        const name = memberName(node);
        checkRawClient(name, node);
        const model = modelByDelegate.get(name);
        if (model) checkDelegate(node, model);
        const rawMode = RAW_METHODS.get(name);
        if (!rawMode || !isUnscopedClient(node.object)) return;
        reportTenantTables(node, rawSqlTables(rawSqlText(node), rawMode).keys());
      },
      'ObjectPattern > Property'(node) {
        checkRawClient(propertyKeyName(node), node.value);
        checkDestructuredDelegate(node);
      },
    };
  },
};
