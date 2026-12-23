import {
  RAW_METHODS,
  SQL_FRAGMENTS,
  accessorOf,
  delegateNameOf,
  isCalledInPlace,
  memberName,
  propertyKeyName,
  rawSqlTables,
  rawSqlText,
  typesOf,
} from './prisma-access.mjs';
import { calledMethodName, createRelationFinder } from './prisma-relations.mjs';
import { loadPrismaSchema } from './prisma-schema.mjs';
import { TABLE_GRANTS, TABLE_OWNERS } from './table-ownership.map.mjs';

const WRITE_METHODS = new Set([
  'create',
  'createMany',
  'createManyAndReturn',
  'update',
  'updateMany',
  'updateManyAndReturn',
  'upsert',
  'delete',
  'deleteMany',
]);

function indexSchema(models) {
  const modelByDelegate = new Map();
  const modelByTable = new Map();
  for (const [model, { table }] of models) {
    modelByDelegate.set(delegateNameOf(model), model);
    modelByTable.set(table, model);
  }
  return { modelByDelegate, modelByTable };
}

function delegateAccessMode(memberNode) {
  const method = calledMethodName(memberNode);
  if (method === undefined) return 'write';
  return WRITE_METHODS.has(method) ? 'write' : 'read';
}

const messages = {
  foreignDelegate:
    '"{{accessor}}" reads table "{{model}}", which "{{owner}}" owns. Add a named grant to TABLE_GRANTS in tools/generators/src/eslint-rules/table-ownership.map.mjs, or ask the owner through its context.',
  foreignRelation:
    '"{{accessor}}" traverses relation "{{field}}" into table "{{model}}", which "{{owner}}" owns. Add a named grant to TABLE_GRANTS in tools/generators/src/eslint-rules/table-ownership.map.mjs, or ask the owner through its context.',
  foreignRawTable:
    '"{{accessor}}" reads table "{{table}}" in raw SQL, which "{{owner}}" owns. Add a named grant to TABLE_GRANTS in tools/generators/src/eslint-rules/table-ownership.map.mjs, or ask the owner through its context.',
  foreignWrite:
    '"{{accessor}}" writes table "{{model}}" or passes its delegate on. Only the owner "{{owner}}" writes this table, and no grant can permit it. Send a command to the owner, or publish a domain event that the owner handles.',
  unresolvedQuery:
    'Lint cannot read this value, and its type can reach table "{{model}}", which "{{owner}}" owns. Write the object in the query, or give the value a type that holds only its own fields.',
  detachedRawMethod:
    'Lint reads the tables of a statement from one template. Call "{{method}}" as a template tag on the client.',
  sqlFragment:
    'Lint reads the tables of a statement from one template. Write the full SQL in $queryRaw or $executeRaw, and use = ANY(${ids}) for a list.',
};

export function createTableOwnershipRule({ models, owners, grants }) {
  const unowned = [...models.keys()].filter((model) => !owners[model]);
  if (unowned.length > 0) {
    throw new Error(`Prisma models without an owner in TABLE_OWNERS: ${unowned.join(', ')}`);
  }
  const { modelByDelegate, modelByTable } = indexSchema(models);

  function violationOf(accessor, model, mode) {
    const owner = owners[model];
    if (owner === accessor) return undefined;
    if (mode === 'write') return { owner, isWrite: true };
    const granted = grants.some((entry) => entry.accessor === accessor && entry.model === model);
    return granted ? undefined : { owner, isWrite: false };
  }

  return {
    meta: { type: 'problem', schema: [], messages },
    create(context) {
      const accessor = accessorOf(context.filename ?? context.physicalFilename);
      if (!accessor) return {};
      const types = typesOf(context, 'prisma-table-ownership');
      const { isPrismaClient, isPrismaNamespace } = types;
      const { relationsOfCall, relationOfProperty } = createRelationFinder({
        models,
        sourceCode: context.sourceCode,
        types,
      });

      function report(node, model, mode, foreign) {
        const violation = violationOf(accessor, model, mode);
        if (!violation) return;
        const data = { accessor, model, owner: violation.owner, ...foreign.data };
        context.report({
          node,
          messageId: violation.isWrite ? 'foreignWrite' : foreign.messageId,
          data,
        });
      }

      const reportedRelations = new Set();
      const unresolvedNodes = new Set();

      function reportRelation({ node, field, target, mode }) {
        const relation = `${node.range[0]}:${field}`;
        if (reportedRelations.has(relation)) return;
        reportedRelations.add(relation);
        report(node, target, mode, { messageId: 'foreignRelation', data: { field } });
      }

      function reportUnresolved({ node, reachable }) {
        if (unresolvedNodes.has(node)) return;
        for (const { target, mode } of reachable) {
          const violation = violationOf(accessor, target, mode);
          if (!violation) continue;
          unresolvedNodes.add(node);
          context.report({
            node,
            messageId: 'unresolvedQuery',
            data: { model: target, owner: violation.owner },
          });
          return;
        }
      }

      function checkDelegate(node, model) {
        if (!isPrismaClient(node.object)) return;
        report(node.property, model, delegateAccessMode(node), {
          messageId: 'foreignDelegate',
          data: {},
        });
        const { relations, unresolved } = relationsOfCall(node);
        relations.forEach(reportRelation);
        unresolved.forEach(reportUnresolved);
      }

      function reportDetachedRawMethod(node, method) {
        context.report({ node, messageId: 'detachedRawMethod', data: { method } });
      }

      function checkSqlFragment({ node, name, namespace }) {
        if (!SQL_FRAGMENTS.has(name) || !isPrismaNamespace(namespace)) return;
        context.report({ node, messageId: 'sqlFragment' });
      }

      function checkDestructuredProperty(property) {
        const name = propertyKeyName(property);
        checkSqlFragment({ node: property.key, name, namespace: property.parent });
        const model = modelByDelegate.get(name);
        if (!model && !RAW_METHODS.has(name)) return;
        if (!isPrismaClient(property.parent)) return;
        if (model) {
          report(property.key, model, 'write', { messageId: 'foreignDelegate', data: {} });
          return;
        }
        reportDetachedRawMethod(property.key, name);
      }

      function checkRawSql(node, methodMode) {
        if (!isPrismaClient(node.object)) return;
        if (!isCalledInPlace(node)) {
          reportDetachedRawMethod(node.property, memberName(node));
          return;
        }
        for (const [table, mode] of rawSqlTables(rawSqlText(node), methodMode)) {
          const model = modelByTable.get(table);
          if (!model) continue;
          report(node.property, model, mode, { messageId: 'foreignRawTable', data: { table } });
        }
      }

      return {
        MemberExpression(node) {
          const name = memberName(node);
          if (!name) return;
          checkSqlFragment({ node: node.property, name, namespace: node.object });
          const model = modelByDelegate.get(name);
          if (model) {
            checkDelegate(node, model);
            return;
          }
          const rawMode = RAW_METHODS.get(name);
          if (rawMode) checkRawSql(node, rawMode);
        },
        'ObjectPattern > Property': checkDestructuredProperty,
        Property(node) {
          if (node.parent?.type !== 'ObjectExpression') return;
          const relation = relationOfProperty(node);
          if (relation) reportRelation(relation);
        },
      };
    },
  };
}

export default createTableOwnershipRule({
  models: loadPrismaSchema(),
  owners: TABLE_OWNERS,
  grants: TABLE_GRANTS,
});
