const PRISMA_CLIENT_SEGMENT = '/generated/prisma/';
const CLIENT_MARKER = '$queryRaw';
const SQL_IDENTIFIER = String.raw`(?:"[^"]+"|[A-Za-z_][A-Za-z0-9_$]*)`;
const TABLE_KEYWORD =
  /\b(INSERT\s+INTO|DELETE\s+FROM|MERGE\s+INTO|TRUNCATE(?:\s+TABLE)?|(?:ALTER|DROP)\s+TABLE(?:\s+IF\s+EXISTS)?|UPDATE|INTO|FROM|JOIN|USING|TABLE)\b/gi;
const READ_TABLE_KEYWORDS = new Set(['FROM', 'JOIN', 'USING', 'TABLE']);
const TABLE_NAME = new RegExp(
  String.raw`^\s*(?:ONLY\s+)?(?:${SQL_IDENTIFIER}\s*\.\s*)?(${SQL_IDENTIFIER})`,
  'i',
);
const NEXT_LISTED_TABLE = new RegExp(String.raw`^\s*(?:(?:AS\s+)?${SQL_IDENTIFIER}\s*)?,`, 'i');
export const RAW_METHODS = new Map([
  ['$queryRaw', 'read'],
  ['$queryRawUnsafe', 'read'],
  ['$executeRaw', 'write'],
  ['$executeRawUnsafe', 'write'],
]);

function splitPath(filename) {
  return String(filename ?? '')
    .replace(/\\/g, '/')
    .split('/');
}

export function normalizePath(filename) {
  return String(filename).replace(/\\/g, '/');
}

function sequenceIndex(segments, sequence) {
  return segments.findIndex((_segment, index) =>
    sequence.every((expected, offset) => segments[index + offset] === expected),
  );
}

function groupAccessorOf(segments, group) {
  const rootIndex = sequenceIndex(segments, ['libs', group, 'src']);
  if (rootIndex === -1) return undefined;
  const folderIndex = rootIndex + 3;
  return segments.length > folderIndex + 1 ? `${group}/${segments[folderIndex]}` : undefined;
}

export function accessorOf(filename) {
  const segments = splitPath(filename);
  const groupAccessor = groupAccessorOf(segments, 'modules') ?? groupAccessorOf(segments, 'infra');
  if (groupAccessor) return groupAccessor;
  const appIndex = segments.findIndex(
    (segment, index) => segment === 'apps' && segments[index + 2] === 'src',
  );
  return appIndex === -1 ? undefined : `apps/${segments[appIndex + 1]}`;
}

export function delegateNameOf(model) {
  return model.charAt(0).toLowerCase() + model.slice(1);
}

function declaredInPrismaClient(symbol) {
  return (symbol?.declarations ?? []).some((declaration) =>
    normalizePath(declaration.getSourceFile().fileName).includes(PRISMA_CLIENT_SEGMENT),
  );
}

export function memberName(node) {
  if (!node.computed && node.property.type === 'Identifier') return node.property.name;
  if (
    node.computed &&
    node.property.type === 'Literal' &&
    typeof node.property.value === 'string'
  ) {
    return node.property.value;
  }
  return undefined;
}

export function propertyKeyName(property) {
  if (property.computed) return undefined;
  if (property.key.type === 'Identifier') return property.key.name;
  if (property.key.type === 'Literal' && typeof property.key.value === 'string') {
    return property.key.value;
  }
  return undefined;
}

export function rawSqlText(memberNode) {
  const parent = memberNode.parent;
  if (parent?.type === 'TaggedTemplateExpression' && parent.tag === memberNode) {
    return parent.quasi.quasis.map((quasi) => quasi.value.cooked ?? '').join(' ');
  }
  if (parent?.type !== 'CallExpression' || parent.callee !== memberNode) return '';
  const [query] = parent.arguments;
  if (query?.type === 'Literal' && typeof query.value === 'string') return query.value;
  if (query?.type === 'TemplateLiteral') {
    return query.quasis.map((quasi) => quasi.value.cooked ?? '').join(' ');
  }
  return '';
}

function unquotedTableName(identifier) {
  const name = identifier.startsWith('"') ? identifier.slice(1, -1) : identifier;
  return name.toLowerCase();
}

function listedTables(text) {
  const tables = [];
  let rest = text;
  for (;;) {
    const table = TABLE_NAME.exec(rest);
    if (!table) return tables;
    tables.push(unquotedTableName(table[1]));
    rest = rest.slice(table[0].length);
    const separator = NEXT_LISTED_TABLE.exec(rest);
    if (!separator) return tables;
    rest = rest.slice(separator[0].length);
  }
}

function keywordMode(keyword) {
  const [leadingWord] = keyword.toUpperCase().split(/\s+/);
  return READ_TABLE_KEYWORDS.has(leadingWord) ? 'read' : 'write';
}

function tableReferences(sql) {
  return [...sql.matchAll(TABLE_KEYWORD)].flatMap((match) => {
    const mode = keywordMode(match[1]);
    const following = sql.slice(match.index + match[0].length);
    return listedTables(following).map((table) => ({ table, mode }));
  });
}

export function rawSqlTables(sql, methodMode) {
  const references = tableReferences(sql);
  const writesNoKnownTarget =
    methodMode === 'write' && !references.some(({ mode }) => mode === 'write');
  const tables = new Map();
  for (const { table, mode } of references) {
    if (tables.get(table) === 'write') continue;
    tables.set(table, mode === 'write' || writesNoKnownTarget ? 'write' : 'read');
  }
  return tables;
}

export function typesOf(context, ruleName) {
  const services = context.sourceCode.parserServices;
  if (!services?.program || !services.esTreeNodeToTSNodeMap) {
    throw new Error(
      `${ruleName} needs type information for ${context.filename}: lint the file with parserOptions.projectService.`,
    );
  }
  const checker = services.program.getTypeChecker();
  const tsNodeOf = (node) => services.esTreeNodeToTSNodeMap.get(node);
  const typeOf = (node) => checker.getNonNullableType(checker.getTypeAtLocation(tsNodeOf(node)));

  return {
    checker,
    tsNodeOf,
    typeNameOf: (node) => typeOf(node).symbol?.name,
    isPrismaClient: (node) =>
      declaredInPrismaClient(checker.getPropertyOfType(typeOf(node), CLIENT_MARKER)),
  };
}
