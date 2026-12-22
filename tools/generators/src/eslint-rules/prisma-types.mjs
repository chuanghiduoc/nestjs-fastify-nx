import ts from 'typescript';

const OBJECT_TYPE = ts.TypeFlags.Object | ts.TypeFlags.Intersection;
const EMPTY_TYPE = ts.TypeFlags.Never | ts.TypeFlags.Undefined | ts.TypeFlags.Null;

export function flattenTypes(types) {
  return types.flatMap((type) => (type.isUnion() ? flattenTypes(type.types) : [type]));
}

export function propertyMatches(checker, types, field) {
  return types.flatMap((type) => {
    const symbol = checker.getPropertyOfType(type, field);
    return symbol ? [{ type, symbol }] : [];
  });
}

export function valueTypesOf(checker, matches) {
  return flattenTypes(
    matches.map(({ symbol }) => checker.getNonNullableType(checker.getTypeOfSymbol(symbol))),
  );
}

export function elementTypesOf(types) {
  return flattenTypes(types.map((type) => type.getNumberIndexType()).filter(Boolean));
}

function isBooleanLiteral(checker, type, value) {
  return Boolean(type.flags & ts.TypeFlags.BooleanLiteral) && checker.typeToString(type) === value;
}

function isDataObject(type) {
  return Boolean(type.flags & OBJECT_TYPE) && type.getCallSignatures().length === 0;
}

function createPairQueue() {
  const seen = new Map();
  const pairs = [];
  return {
    pairs,
    add(actual, expected) {
      const partners = seen.get(actual) ?? new Set();
      if (partners.has(expected)) return;
      seen.set(actual, partners.add(expected));
      pairs.push([actual, expected]);
    },
  };
}

export function createTypeSearch({ checker, relationFieldNames, relationsOfField }) {
  function possibleTypesOf(type) {
    const constrained = checker.getBaseConstraintOfType(type) ?? type;
    return flattenTypes([checker.getNonNullableType(constrained)]).filter(
      (member) => !(member.flags & EMPTY_TYPE) && !isBooleanLiteral(checker, member, 'false'),
    );
  }

  function fieldsOf(type) {
    const fields = checker
      .getPropertiesOfType(type)
      .map((symbol) => ({ field: symbol.name, type: checker.getTypeOfSymbol(symbol) }));
    const indexed = type.getStringIndexType();
    if (!indexed) return fields;
    return [...fields, ...[...relationFieldNames].map((field) => ({ field, type: indexed }))];
  }

  function searchFields([actual, expected], { queue, found }) {
    for (const { field, type } of fieldsOf(actual)) {
      const matches = propertyMatches(checker, [expected], field);
      const held = matches.length > 0 ? possibleTypesOf(type) : [];
      if (held.length === 0) continue;
      const holdsTrue = held.some((member) => isBooleanLiteral(checker, member, 'true'));
      found.push(...relationsOfField(field, matches, holdsTrue ? 'all' : 'listed'));
      enqueue(queue, held, valueTypesOf(checker, matches));
    }
  }

  function enqueue(queue, actualTypes, expectedTypes) {
    for (const actual of actualTypes.filter(isDataObject)) {
      for (const expected of expectedTypes.filter(isDataObject)) queue.add(actual, expected);
    }
  }

  return function relationsHeldBy(type, expectedTypes) {
    const queue = createPairQueue();
    const found = [];
    enqueue(queue, possibleTypesOf(checker.getAwaitedType(type) ?? type), expectedTypes);
    for (const pair of queue.pairs) {
      const [actualElement, expectedElement] = pair.map((side) => side.getNumberIndexType());
      if (actualElement && expectedElement) {
        enqueue(queue, possibleTypesOf(actualElement), flattenTypes([expectedElement]));
        continue;
      }
      searchFields(pair, { queue, found });
    }
    return found;
  };
}
