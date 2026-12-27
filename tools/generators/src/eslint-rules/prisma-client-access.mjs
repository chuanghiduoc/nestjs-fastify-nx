import { accessorOf, memberName, propertyKeyName, typesOf } from './prisma-access.mjs';
import { createQueryVisitor } from './prisma-queries.mjs';
import {
  assertTenantTablesAreProtected,
  loadPrismaSchema,
  loadTenantTables,
} from './prisma-schema.mjs';
import { TABLES_WITHOUT_RLS } from './table-ownership.map.mjs';

const RULE_NAME = 'prisma-client-access';
const RAW_CLIENTS = new Set(['db', 'dbRead']);
const RAW_CLIENT_TYPE = 'PostgresClient';
const CLIENT_OWNER = 'infra/database';
const LIBRARY_WITH_ITS_OWN_TRANSACTIONS = 'createBetterAuth';
const TENANT_SCOPES = new Set(['runTenantScoped', 'withTenantContext']);
const WRAPPERS = new Set([
  'AwaitExpression',
  'TSAsExpression',
  'TSNonNullExpression',
  'TSSatisfiesExpression',
]);

const models = loadPrismaSchema();
const tenantTables = loadTenantTables();
assertTenantTablesAreProtected(models, tenantTables, TABLES_WITHOUT_RLS);

function isHandedToBetterAuth(node) {
  const call = node.parent;
  return (
    call?.type === 'CallExpression' &&
    call.callee.name === LIBRARY_WITH_ITS_OWN_TRANSACTIONS &&
    call.arguments.includes(node)
  );
}

function findVariable(scope, name) {
  for (let current = scope; current; current = current.upper) {
    const variable = current.set.get(name);
    if (variable) return variable;
  }
  return undefined;
}

function callThatTakes(callback) {
  let node = callback;
  while (['Property', 'ObjectExpression', 'ArrayExpression'].includes(node.parent.type)) {
    node = node.parent;
  }
  const { parent } = node;
  const isArgument = parent.type === 'CallExpression' && parent.arguments.includes(node);
  return isArgument && parent.callee.type === 'MemberExpression' ? parent : undefined;
}

function sourceOf(node) {
  if (node.type === 'MemberExpression') return node.object;
  if (node.type === 'CallExpression') return node.callee;
  if (node.type === 'TaggedTemplateExpression') return node.tag;
  return WRAPPERS.has(node.type) ? (node.expression ?? node.argument) : undefined;
}

function createScopeCheck(sourceCode) {
  const visited = new Set();

  function isScopedParameter(callback) {
    const call = callThatTakes(callback);
    if (!call) return false;
    return TENANT_SCOPES.has(memberName(call.callee)) || isScoped(call.callee.object);
  }

  function isScopedDefinition(definition) {
    if (definition?.type === 'Parameter') return isScopedParameter(definition.node);
    const isConstant = definition?.type === 'Variable' && definition.parent.kind === 'const';
    return isConstant && isScoped(definition.node.init);
  }

  function isScopedPattern({ parent }) {
    if (parent.type === 'VariableDeclarator') return isScoped(parent.init);
    return parent.type.includes('Function') && isScopedParameter(parent);
  }

  function isScoped(node) {
    if (!node || visited.has(node)) return false;
    visited.add(node);
    if (node.type === 'ObjectPattern') return isScopedPattern(node);
    if (node.type !== 'Identifier') return isScoped(sourceOf(node));
    return isScopedDefinition(findVariable(sourceCode.getScope(node), node.name)?.defs[0]);
  }

  return isScoped;
}

const messages = {
  rawClient:
    'The raw client ignores the active transaction. Use writeTarget(), readTarget() or runTenantScoped().',
  unscopedTenantTable:
    'Table "{{table}}" has row-level security. Without a tenant scope a query returns no row and no error. Use the client that runTenantScoped() passes to its callback, and write each condition in the query.',
};

export default {
  meta: { type: 'problem', schema: [], messages },
  create(context) {
    const { sourceCode } = context;
    const ownsTheClient = accessorOf(context.filename) === CLIENT_OWNER;
    const { prismaTypeOf } = typesOf(context, RULE_NAME);
    const queries = createQueryVisitor({
      context,
      ruleName: RULE_NAME,
      models,
      onAccess({ node, table, client }) {
        if (!tenantTables.has(table) || createScopeCheck(sourceCode)(client)) return;
        context.report({ node, messageId: 'unscopedTenantTable', data: { table } });
      },
      onUnreadable: () => undefined,
    });

    function checkRawClient(name, node) {
      if (ownsTheClient || !RAW_CLIENTS.has(name) || isHandedToBetterAuth(node)) return;
      if (prismaTypeOf(node)?.name === RAW_CLIENT_TYPE) {
        context.report({ node, messageId: 'rawClient' });
      }
    }

    return {
      ...queries,
      MemberExpression(node) {
        checkRawClient(memberName(node), node);
        queries.MemberExpression(node);
      },
      'ObjectPattern > Property'(node) {
        checkRawClient(propertyKeyName(node), node.value);
        queries['ObjectPattern > Property'](node);
      },
    };
  },
};
