import ts from 'typescript';
import { memberName, normalizePath, propertyKeyName } from './prisma-access.mjs';
import { createQueryWalker } from './prisma-query-values.mjs';
import { createTypeSearch, flattenTypes, propertyMatches, valueTypesOf } from './prisma-types.mjs';

const PRISMA_MODEL_FILE = /\/generated\/prisma\/models\/(\w+)\.ts$/;
const WRITE_INPUT_TYPE = /Create|Update|Upsert/;
const COUNT_FIELD = '_count';

function enclosingTypeName(declaration) {
  for (let node = declaration.parent; node; node = node.parent) {
    if (ts.isTypeAliasDeclaration(node) || ts.isInterfaceDeclaration(node)) return node.name.text;
  }
  return '';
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

export function createRelationFinder({ models, sourceCode, types }) {
  const { checker, tsNodeOf, esTreeNodeOf } = types;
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

  function relationsOfField(field, matches, countScope) {
    if (field === COUNT_FIELD) return countScope === 'all' ? relationsOfFullCount(matches) : [];
    if (!relationFieldNames.has(field)) return [];
    const relation = relationOfMatches(models, matches, field);
    return relation ? [relation] : [];
  }

  function relationsOfValue(field, matches, value) {
    if (value.kind === ts.SyntaxKind.FalseKeyword) return [];
    const countScope = value.kind === ts.SyntaxKind.TrueKeyword ? 'all' : 'listed';
    return relationsOfField(field, matches, countScope);
  }

  const relationsHeldBy = createTypeSearch({ checker, relationFieldNames, relationsOfField });

  function reportNodeOf(site) {
    const node = esTreeNodeOf(site);
    return node.type === 'Property' ? node.key : node;
  }

  function relationsOfCall(memberNode) {
    const call = delegateCallOf(memberNode);
    const [argument] = call?.arguments ?? [];
    const relations = [];
    const unresolved = [];
    if (!argument) return { relations, unresolved };
    const walk = createQueryWalker({
      checker,
      sourceFile: tsNodeOf(sourceCode.ast),
      visitProperty({ field, matches, value, site }) {
        const node = reportNodeOf(site);
        const found = relationsOfValue(field, matches, value);
        relations.push(...found.map((relation) => ({ node, ...relation })));
      },
      visitUnresolved({ node, types: expected, site }) {
        const reachable = relationsHeldBy(checker.getTypeAtLocation(node), expected);
        if (reachable.length > 0) unresolved.push({ node: reportNodeOf(site), reachable });
      },
    });
    const argumentNode = tsNodeOf(argument);
    walk(argumentNode, argumentTypesOf(call), argumentNode);
    return { relations, unresolved };
  }

  function relationOfProperty(property) {
    const field = propertyKeyName(property);
    if (!field || !relationFieldNames.has(field)) return undefined;
    const contextual = checker.getContextualType(tsNodeOf(property.parent));
    if (!contextual) return undefined;
    const matches = propertyMatches(checker, flattenTypes([contextual]), field);
    const [relation] = relationsOfValue(field, matches, tsNodeOf(property.value));
    return relation && { node: property.key, ...relation };
  }

  return { relationsOfCall, relationOfProperty };
}
