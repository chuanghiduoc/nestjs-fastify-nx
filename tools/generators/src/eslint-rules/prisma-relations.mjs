import ts from 'typescript';
import { memberName, normalizePath, propertyKeyName } from './prisma-access.mjs';

const PRISMA_MODEL_FILE = /\/generated\/prisma\/models\/(\w+)\.ts$/;
const WRITE_INPUT_TYPE = /Create|Update|Upsert/;
const COUNT_FIELD = '_count';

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
  return { field, target, mode: WRITE_INPUT_TYPE.test(typeName) ? 'write' : 'read' };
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

function relationFieldNamesOf(models) {
  return new Set([...models.values()].flatMap(({ relations }) => [...relations.keys()]));
}

export function findVariable(scope, name) {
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

function propertyMatches(checker, types, field) {
  return types.flatMap((type) => {
    const symbol = checker.getPropertyOfType(type, field);
    return symbol ? [{ type, symbol }] : [];
  });
}

function valueTypesOf(checker, matches) {
  return flattenTypes(
    matches.map(({ symbol }) => checker.getNonNullableType(checker.getTypeOfSymbol(symbol))),
  );
}

function isLiteral(node, value) {
  return node.type === 'Literal' && node.value === value;
}

function createTypeWalker({ checker, sourceCode, visitProperty }) {
  const resolving = new Set();

  function walkObject(node, types) {
    for (const property of node.properties) {
      if (property.type === 'SpreadElement') {
        walk(property.argument, types);
        continue;
      }
      const field = propertyKeyName(property);
      const matches = field ? propertyMatches(checker, types, field) : [];
      if (matches.length === 0) continue;
      visitProperty(property, field, matches);
      walk(property.value, valueTypesOf(checker, matches));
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

  return walk;
}

export function calledMethodName(memberNode) {
  const parent = memberNode.parent;
  if (parent?.type !== 'MemberExpression' || parent.object !== memberNode) return undefined;
  return memberName(parent);
}

function delegateCallOf(memberNode) {
  const methodNode = memberNode.parent;
  const call = methodNode?.parent;
  return call?.type === 'CallExpression' && call.callee === methodNode ? call : undefined;
}

export function createRelationFinder({ models, sourceCode, types: { checker, tsNodeOf } }) {
  const relationFieldNames = relationFieldNamesOf(models);

  function argumentTypesOf(call) {
    const signature = checker.getResolvedSignature(tsNodeOf(call));
    const constraint = signature?.getDeclaration()?.typeParameters?.[0]?.constraint;
    if (constraint) return flattenTypes([checker.getTypeFromTypeNode(constraint)]);
    const [parameter] = signature?.getParameters() ?? [];
    if (!parameter) return [];
    return flattenTypes([checker.getNonNullableType(checker.getTypeOfSymbol(parameter))]);
  }

  function relationsOfFullCount(matches) {
    const selects = propertyMatches(checker, valueTypesOf(checker, matches), 'select');
    return valueTypesOf(checker, selects).flatMap((type) =>
      checker
        .getPropertiesOfType(type)
        .map((symbol) => relationOfMatch(models, { type, symbol }, symbol.name))
        .filter(Boolean),
    );
  }

  function relationsAt(property, field, matches) {
    if (field === COUNT_FIELD) {
      return isLiteral(property.value, true) ? relationsOfFullCount(matches) : [];
    }
    if (!relationFieldNames.has(field) || isLiteral(property.value, false)) return [];
    const relation = relationOfMatches(models, matches, field);
    return relation ? [relation] : [];
  }

  function relationsOfCall(memberNode) {
    const call = delegateCallOf(memberNode);
    const [argument] = call?.arguments ?? [];
    if (!argument) return [];
    const relations = [];
    const walk = createTypeWalker({
      checker,
      sourceCode,
      visitProperty(property, field, matches) {
        const found = relationsAt(property, field, matches);
        relations.push(...found.map((relation) => ({ property, ...relation })));
      },
    });
    walk(argument, argumentTypesOf(call));
    return relations;
  }

  function relationOfProperty(property) {
    const field = propertyKeyName(property);
    if (!field || !relationFieldNames.has(field)) return undefined;
    const contextual = checker.getContextualType(tsNodeOf(property.parent));
    if (!contextual) return undefined;
    const matches = propertyMatches(checker, flattenTypes([contextual]), field);
    const [relation] = relationsAt(property, field, matches);
    return relation && { property, ...relation };
  }

  return { relationsOfCall, relationOfProperty };
}
