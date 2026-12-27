import {
  literalText,
  memberName,
  propertyKeyName,
  rawSqlTables,
  typesOf,
} from './prisma-access.mjs';

const MODEL_NAMESPACE = 'OrmNamespace';
const TABLE = 'TableProxy';
const TABLE_NAME_ARGUMENT = 2;
const RAW_TAGS = new Set(['RawTagFor', 'ContractRawTag', 'RawSqlTag', 'OrmRawSqlTag']);
const RELATION_TYPES = new Map([
  ['ToOneRelationAccessor', { targetArgument: 2, mode: 'read' }],
  ['ToManyRelationAccessor', { targetArgument: 2, mode: 'read' }],
  ['RelationMutationCreate', { targetArgument: 1, mode: 'write' }],
  ['RelationMutationConnect', { targetArgument: 1, mode: 'write' }],
  ['RelationMutationDisconnect', { targetArgument: 1, mode: 'write' }],
]);
const MODEL_READS = new Set([
  'aggregate',
  'all',
  'avg',
  'avgDecimal',
  'count',
  'countBigInt',
  'first',
  'firstOrThrow',
  'max',
  'min',
  'sum',
  'sumBigInt',
]);
const JOINS = [
  'innerJoin',
  'outerLeftJoin',
  'outerRightJoin',
  'outerFullJoin',
  'lateralJoin',
  'outerLateralJoin',
];
const TABLE_READS = new Set(['select', 'columns', ...JOINS]);
const TAKES_A_TABLE = new Set(['from', ...JOINS]);

function calledMethod(node) {
  return node?.type === 'CallExpression' && node.callee.type === 'MemberExpression'
    ? memberName(node.callee)
    : undefined;
}

function accessMode(start, reads) {
  let node = start;
  while (node.parent.type === 'MemberExpression' && node.parent.object === node) {
    if (reads.has(memberName(node.parent))) return 'read';
    node = node.parent;
    if (node.parent.type === 'CallExpression' && node.parent.callee === node) node = node.parent;
  }
  const isJoined =
    node.parent.arguments?.includes(node) && TAKES_A_TABLE.has(calledMethod(node.parent));
  return isJoined ? 'read' : 'write';
}

function templateText(template) {
  return template.quasis.map((quasi) => quasi.value.cooked ?? '').join(' ');
}

export function createQueryVisitor({ context, ruleName, models, onAccess, onUnreadable }) {
  const { prismaTypeOf, literalPropertyOf } = typesOf(context, ruleName);

  function onModel(node, model, mode, client) {
    if (!models.has(model)) return onUnreadable(node);
    onAccess({ kind: 'model', node, model, table: models.get(model).table, mode, client });
  }

  function onRelation(relation) {
    onAccess({ kind: 'relation', table: models.get(relation.model)?.table, ...relation });
  }

  function onTable(node, table, mode, client) {
    onAccess({ kind: 'table', node, table, mode, client });
  }

  function relationOf(type) {
    const relation = RELATION_TYPES.get(type?.name);
    if (!relation) return undefined;
    return { model: literalText(type.typeArguments[relation.targetArgument]), mode: relation.mode };
  }

  function checkValue({ node, value, field, client, isDetached }) {
    const type = prismaTypeOf(value);
    const relation = relationOf(type);
    if (relation) {
      onRelation({ ...relation, node, field, client });
      return;
    }
    const table = type?.name === TABLE && literalText(type.typeArguments[TABLE_NAME_ARGUMENT]);
    if (table) onTable(node, table, isDetached ? 'write' : accessMode(value, TABLE_READS), client);
  }

  function checkMember(node) {
    const { object, property } = node;
    const name = memberName(node);
    const owner = prismaTypeOf(object)?.name;
    if (owner === MODEL_NAMESPACE) onModel(property, name, accessMode(node, MODEL_READS), object);
    else if (owner !== TABLE)
      checkValue({ node: property, value: node, field: name, client: object });
  }

  function checkDestructured(property) {
    if (property.type !== 'Property') return;
    const { key, value, parent } = property;
    const name = propertyKeyName(property);
    if (prismaTypeOf(parent)?.name === MODEL_NAMESPACE) {
      onModel(key, name, 'write', parent);
      return;
    }
    const target = value.type === 'AssignmentPattern' ? value.left : value;
    checkValue({ node: key, value: target, field: name, client: parent, isDetached: true });
  }

  function checkInclude(node) {
    const [relation] = node.arguments;
    const client = node.callee.object;
    const owner = literalPropertyOf(client, 'modelName');
    if (!relation || !owner) return;
    const field = relation.value;
    const model = models.get(owner)?.relations.get(field);
    if (model) onRelation({ node: relation, model, field, mode: 'read', client });
    else onUnreadable(relation);
  }

  function checkCall(node) {
    if (RAW_TAGS.has(prismaTypeOf(node.callee)?.name)) {
      onUnreadable(node.callee);
      return;
    }
    if (node.callee.type !== 'MemberExpression') return;
    if (memberName(node.callee) === 'include') {
      checkInclude(node);
      return;
    }
    const relation = relationOf(prismaTypeOf(node));
    if (relation?.mode !== 'write') return;
    onRelation({
      ...relation,
      node: node.callee.property,
      field: relation.model,
      client: node.callee.object,
    });
  }

  function checkRawSql(node) {
    if (!RAW_TAGS.has(prismaTypeOf(node.tag)?.name)) return;
    const method = node.parent.type === 'MemberExpression' ? memberName(node.parent) : undefined;
    const defaultMode = method === 'affectedCount' ? 'write' : 'read';
    for (const [table, mode] of rawSqlTables(templateText(node.quasi), defaultMode)) {
      onTable(node.tag, table, mode, node.tag);
    }
  }

  return {
    MemberExpression: checkMember,
    'ObjectPattern > Property': checkDestructured,
    CallExpression: checkCall,
    TaggedTemplateExpression: checkRawSql,
  };
}
