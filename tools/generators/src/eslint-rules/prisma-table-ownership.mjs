import ts from 'typescript';
import {
  RAW_METHODS,
  accessorOf,
  delegateNameOf,
  memberName,
  normalizePath,
  propertyKeyName,
  rawSqlTables,
  rawSqlText,
  typesOf,
} from './prisma-access.mjs';
import { loadPrismaSchema } from './prisma-schema.mjs';
import { TABLE_GRANTS, TABLE_OWNERS } from './table-ownership.map.mjs';

const PRISMA_MODEL_FILE = /\/generated\/prisma\/models\/(\w+)\.ts$/;
const WRITE_INPUT_TYPE = /Create|Update|Upsert/;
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
  const relationFieldNames = new Set();
  for (const [model, { table, relations }] of models) {
    modelByDelegate.set(delegateNameOf(model), model);
    modelByTable.set(table, model);
    for (const field of relations.keys()) relationFieldNames.add(field);
  }
  return { modelByDelegate, modelByTable, relationFieldNames };
}

function enclosingTypeName(declaration) {
  for (let node = declaration.parent; node; node = node.parent) {
    if (ts.isTypeAliasDeclaration(node) || ts.isInterfaceDeclaration(node)) return node.name.text;
  }
  return '';
}

function flattenTypes(types) {
  return types.flatMap((type) => (type.isUnion() ? flattenTypes(type.types) : [type]));
}

function relationDeclaredIn(models, declaration, field, typeName) {
  const fileName = normalizePath(declaration.getSourceFile().fileName);
  const model = PRISMA_MODEL_FILE.exec(fileName)?.[1];
  const target = model && models.get(model)?.relations.get(field);
  if (!target) return undefined;
  return { target, mode: WRITE_INPUT_TYPE.test(typeName) ? 'write' : 'read' };
}

function relationOfMatch(models, { type, symbol }, field) {
  for (const declaration of symbol.declarations ?? []) {
    const relation = relationDeclaredIn(models, declaration, field, enclosingTypeName(declaration));
    if (relation) return relation;
  }
  const alias = type.aliasSymbol;
  for (const declaration of alias?.declarations ?? []) {
    const relation = relationDeclaredIn(models, declaration, field, alias.name);
    if (relation) return relation;
  }
  return undefined;
}

function relationOfMatches(models, matches, field) {
  for (const match of matches) {
    const relation = relationOfMatch(models, match, field);
    if (relation) return relation;
  }
  return undefined;
}

function findVariable(scope, name) {
  for (let current = scope; current; current = current.upper) {
    const variable = current.set.get(name);
    if (variable) return variable;
  }
  return undefined;
}

function initializerOf(variable) {
  const definition = variable?.defs[0];
  return definition?.type === 'Variable' ? definition.node.init : undefined;
}

function createTypeWalker({ checker, sourceCode, visitProperty }) {
  const resolving = new Set();

  function propertyMatches(types, field) {
    return types.flatMap((type) => {
      const symbol = checker.getPropertyOfType(type, field);
      return symbol ? [{ type, symbol }] : [];
    });
  }

  function valueTypesOf(matches) {
    return flattenTypes(
      matches.map(({ symbol }) => checker.getNonNullableType(checker.getTypeOfSymbol(symbol))),
    );
  }

  function walkObject(node, types) {
    for (const property of node.properties) {
      if (property.type === 'SpreadElement') {
        walk(property.argument, types);
        continue;
      }
      const field = propertyKeyName(property);
      const matches = field ? propertyMatches(types, field) : [];
      if (matches.length === 0) continue;
      visitProperty(property, field, matches);
      walk(property.value, valueTypesOf(matches));
    }
  }

  function walkArray(node, types) {
    const elementTypes = flattenTypes(
      types.map((type) => type.getNumberIndexType()).filter(Boolean),
    );
    for (const element of node.elements) {
      walk(element?.type === 'SpreadElement' ? element.argument : element, elementTypes);
    }
  }

  function walkIdentifier(node, types) {
    const initializer = initializerOf(findVariable(sourceCode.getScope(node), node.name));
    if (!initializer || resolving.has(initializer)) return;
    resolving.add(initializer);
    walk(initializer, types);
    resolving.delete(initializer);
  }

  function walk(node, types) {
    switch (node?.type) {
      case 'ObjectExpression':
        walkObject(node, types);
        return;
      case 'ArrayExpression':
        walkArray(node, types);
        return;
      case 'ConditionalExpression':
        walk(node.consequent, types);
        walk(node.alternate, types);
        return;
      case 'LogicalExpression':
        walk(node.left, types);
        walk(node.right, types);
        return;
      case 'TSAsExpression':
      case 'TSSatisfiesExpression':
      case 'TSNonNullExpression':
        walk(node.expression, types);
        return;
      case 'Identifier':
        walkIdentifier(node, types);
        return;
      default:
        return;
    }
  }

  return { walk, propertyMatches };
}

function calledMethodName(memberNode) {
  const parent = memberNode.parent;
  if (parent?.type !== 'MemberExpression' || parent.object !== memberNode) return undefined;
  return memberName(parent);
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
};

export function createTableOwnershipRule({ models, owners, grants }) {
  const unowned = [...models.keys()].filter((model) => !owners[model]);
  if (unowned.length > 0) {
    throw new Error(`Prisma models without an owner in TABLE_OWNERS: ${unowned.join(', ')}`);
  }
  const { modelByDelegate, modelByTable, relationFieldNames } = indexSchema(models);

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
      const { checker, tsNodeOf, isPrismaClient } = typesOf(context, 'prisma-table-ownership');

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

      function reportRelation(property, field, matches) {
        if (!relationFieldNames.has(field) || reportedRelations.has(property)) return;
        const relation = relationOfMatches(models, matches, field);
        if (!relation) return;
        reportedRelations.add(property);
        report(property.key, relation.target, relation.mode, {
          messageId: 'foreignRelation',
          data: { field },
        });
      }

      const walker = createTypeWalker({
        checker,
        sourceCode: context.sourceCode,
        visitProperty: reportRelation,
      });

      function delegateArgumentTypes(call) {
        const signature = checker.getResolvedSignature(tsNodeOf(call));
        const constraint = signature?.getDeclaration()?.typeParameters?.[0]?.constraint;
        if (constraint) return flattenTypes([checker.getTypeFromTypeNode(constraint)]);
        const [parameter] = signature?.getParameters() ?? [];
        if (!parameter) return [];
        return flattenTypes([checker.getNonNullableType(checker.getTypeOfSymbol(parameter))]);
      }

      function checkDelegateArguments(memberNode) {
        const methodNode = memberNode.parent;
        const call = methodNode?.parent;
        if (call?.type !== 'CallExpression' || call.callee !== methodNode) return;
        const [argument] = call.arguments;
        if (argument) walker.walk(argument, delegateArgumentTypes(call));
      }

      function checkDelegate(node, model) {
        if (!isPrismaClient(node.object)) return;
        report(node.property, model, delegateAccessMode(node), {
          messageId: 'foreignDelegate',
          data: {},
        });
        checkDelegateArguments(node);
      }

      function checkDestructuredDelegates(declarator) {
        if (!isPrismaClient(declarator.init)) return;
        for (const property of declarator.id.properties) {
          if (property.type !== 'Property') continue;
          const model = modelByDelegate.get(propertyKeyName(property));
          if (!model) continue;
          report(property.key, model, 'write', { messageId: 'foreignDelegate', data: {} });
        }
      }

      function checkRawSql(node, methodMode) {
        if (!isPrismaClient(node.object)) return;
        for (const [table, mode] of rawSqlTables(rawSqlText(node), methodMode)) {
          const model = modelByTable.get(table);
          if (!model) continue;
          report(node.property, model, mode, { messageId: 'foreignRawTable', data: { table } });
        }
      }

      function checkContextualRelation(property) {
        const field = propertyKeyName(property);
        if (!field || !relationFieldNames.has(field)) return;
        const contextual = checker.getContextualType(tsNodeOf(property.parent));
        if (!contextual) return;
        reportRelation(property, field, walker.propertyMatches(flattenTypes([contextual]), field));
      }

      return {
        MemberExpression(node) {
          const name = memberName(node);
          if (!name) return;
          const model = modelByDelegate.get(name);
          if (model) {
            checkDelegate(node, model);
            return;
          }
          const rawMode = RAW_METHODS.get(name);
          if (rawMode) checkRawSql(node, rawMode);
        },
        VariableDeclarator(node) {
          if (node.id.type === 'ObjectPattern' && node.init) checkDestructuredDelegates(node);
        },
        Property(node) {
          if (node.parent?.type === 'ObjectExpression') checkContextualRelation(node);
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
