import ts from 'typescript';
import { elementTypesOf, flattenTypes, propertyMatches, valueTypesOf } from './prisma-types.mjs';

const FALLBACK_OPERATORS = new Set([
  ts.SyntaxKind.BarBarToken,
  ts.SyntaxKind.QuestionQuestionToken,
]);
const ACCESS_FILTER_FILE = /\/libs\/core\/.*\/authorization\/access-filter\.(?:d\.)?ts$/;
const RIGHT_OPERATORS = new Set([
  ts.SyntaxKind.AmpersandAmpersandToken,
  ts.SyntaxKind.CommaToken,
  ts.SyntaxKind.EqualsToken,
]);

function isWrapper(node) {
  return (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isAwaitExpression(node)
  );
}

export function unwrapped(expression) {
  let node = expression;
  while (isWrapper(node)) node = node.expression;
  return node;
}

function returnedExpressions(body) {
  if (!ts.isBlock(body)) return [body];
  const expressions = [];
  function visit(node) {
    if (ts.isFunctionLike(node) || ts.isClassLike(node)) return;
    if (ts.isReturnStatement(node) && node.expression) expressions.push(node.expression);
    ts.forEachChild(node, visit);
  }
  visit(body);
  return expressions;
}

function isConstant(declaration) {
  if (ts.isVariableDeclaration(declaration)) {
    const isConst = Boolean(ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const);
    return isConst && ts.isIdentifier(declaration.name);
  }
  if (ts.isPropertyDeclaration(declaration)) {
    return Boolean(ts.getCombinedModifierFlags(declaration) & ts.ModifierFlags.Readonly);
  }
  return ts.isPropertyAssignment(declaration);
}

function valuesOfDeclaration(declaration) {
  if (!declaration) return undefined;
  if (ts.isGetAccessor(declaration) && declaration.body) {
    return returnedExpressions(declaration.body);
  }
  return isConstant(declaration) && declaration.initializer ? [declaration.initializer] : undefined;
}

function branchesOf(node) {
  if (ts.isConditionalExpression(node)) return [node.whenTrue, node.whenFalse];
  if (!ts.isBinaryExpression(node)) return undefined;
  const operator = node.operatorToken.kind;
  if (FALLBACK_OPERATORS.has(operator)) return [node.left, node.right];
  return RIGHT_OPERATORS.has(operator) ? [node.right] : undefined;
}

function fieldNamesOf(checker, name) {
  if (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) return [name.text];
  if (!ts.isComputedPropertyName(name)) return [];
  return flattenTypes([checker.getTypeAtLocation(name.expression)])
    .filter((type) => type.isStringLiteral())
    .map((type) => type.value);
}

function narrowsAnotherQuery(declaration) {
  return (
    declaration?.name?.text === 'applyAccessFilter' &&
    ACCESS_FILTER_FILE.test(declaration.getSourceFile().fileName)
  );
}

function createValueReader(checker) {
  function symbolOf(node) {
    const symbol = ts.isShorthandPropertyAssignment(node.parent)
      ? checker.getShorthandAssignmentValueSymbol(node.parent)
      : checker.getSymbolAtLocation(node);
    return symbol && symbol.flags & ts.SymbolFlags.Alias
      ? checker.getAliasedSymbol(symbol)
      : symbol;
  }

  function valuesOfName(name) {
    const declaration = symbolOf(name)?.valueDeclaration;
    if (declaration && ts.isShorthandPropertyAssignment(declaration)) return [declaration.name];
    return valuesOfDeclaration(declaration);
  }

  function filterValuesOf(filter) {
    if (!filter) return [];
    return ts.isIdentifier(filter) ? (valuesOfName(filter) ?? []) : [filter];
  }

  return function valuesOf(node) {
    if (ts.isIdentifier(node)) return valuesOfName(node);
    if (ts.isPropertyAccessExpression(node)) return valuesOfName(node.name);
    if (!ts.isCallExpression(node)) return branchesOf(node);
    const declaration = checker.getResolvedSignature(node)?.getDeclaration();
    if (narrowsAnotherQuery(declaration)) {
      const [query, filter] = node.arguments;
      return [query, ...filterValuesOf(filter).flatMap(inlineWhereOf)];
    }
    return declaration?.body && returnedExpressions(declaration.body);
  };
}

function inlineWhereOf(filter) {
  const node = unwrapped(filter);
  if (!ts.isObjectLiteralExpression(node)) return [];
  return node.properties
    .filter((property) => property.name?.getText() === 'where')
    .flatMap((property) => (ts.isPropertyAssignment(property) ? [property.initializer] : []));
}

export function createQueryWalker({ checker, sourceFile, visitProperty, visitUnresolved }) {
  const valuesOf = createValueReader(checker);
  const resolving = new Set();

  function siteOf(node, site) {
    return node.getSourceFile() === sourceFile ? node : site;
  }

  function walkProperty(property, types, site) {
    if (ts.isSpreadAssignment(property)) {
      walk(property.expression, types, site);
      return;
    }
    const value = ts.isPropertyAssignment(property) ? property.initializer : property.name;
    for (const field of fieldNamesOf(checker, property.name)) {
      const matches = propertyMatches(checker, types, field);
      if (matches.length === 0) continue;
      visitProperty({ field, matches, value: unwrapped(value), site: siteOf(property, site) });
      walk(value, valueTypesOf(checker, matches), site);
    }
  }

  function walkElement(element, types, site) {
    if (ts.isSpreadElement(element)) walk(element.expression, types, site);
    else walk(element, elementTypesOf(types), site);
  }

  function walkValues(values, types, site) {
    for (const value of values) {
      if (resolving.has(value)) continue;
      resolving.add(value);
      walk(value, types, site);
      resolving.delete(value);
    }
  }

  function walk(expression, types, outerSite) {
    const node = unwrapped(expression);
    const site = siteOf(node, outerSite);
    if (ts.isObjectLiteralExpression(node)) {
      node.properties.forEach((property) => walkProperty(property, types, site));
      return;
    }
    if (ts.isArrayLiteralExpression(node)) {
      node.elements.forEach((element) => walkElement(element, types, site));
      return;
    }
    const values = valuesOf(node);
    if (values) walkValues(values, types, site);
    else visitUnresolved({ node, types, site });
  }

  return walk;
}
