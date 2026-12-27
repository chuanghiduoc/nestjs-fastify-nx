const PRISMA_PACKAGES = '/node_modules/@prisma/';
const SQL_IDENTIFIER = String.raw`(?:"[^"]+"|[A-Za-z_][A-Za-z0-9_$]*)`;
const TABLE_KEYWORD =
  /\b(INSERT\s+INTO|DELETE\s+FROM|MERGE\s+INTO|TRUNCATE(?:\s+TABLE)?|(?:ALTER|DROP)\s+TABLE(?:\s+IF\s+EXISTS)?|UPDATE|INTO|FROM|JOIN|USING|TABLE)\b/gi;
const READ_TABLE_KEYWORDS = new Set(['FROM', 'JOIN', 'USING', 'TABLE']);
const LIST_KEYWORDS = new Set(['FROM', 'USING', 'TRUNCATE', 'DROP', 'TABLE']);
const TABLE_NAME = new RegExp(
  String.raw`^\s*(?:(?:ONLY|LATERAL)\b\s*)*(?:${SQL_IDENTIFIER}\s*\.\s*)?(${SQL_IDENTIFIER})`,
  'i',
);
const PARENTHESISED_SOURCE = /^\s*(?:(?:ONLY|LATERAL)\b\s*)*\(/i;
const SUBQUERY = /^[\s(]*(?:SELECT|WITH|VALUES|TABLE)\b/i;
const END_OF_SOURCES =
  /^(?:WHERE|GROUP|HAVING|WINDOW|ORDER|LIMIT|OFFSET|FETCH|FOR|UNION|INTERSECT|EXCEPT|RETURNING|SET|WHEN)$/i;
const LITERAL_OR_WORD =
  /[eE]'(?:[^'\\]|\\[\s\S]|'')*'|'(?:[^']|'')*'|"(?:[^"]|"")*"|[A-Za-z_][\w$]*|(\$(?:[A-Za-z_]\w*)?\$)([\s\S]*?)\1/y;
const SOURCE_TOKEN = /'(?:[^']|'')*'|"(?:[^"]|"")*"|[A-Za-z_][\w$]*|[\s\S]/g;

export function normalizePath(filename) {
  return filename.replaceAll('\\', '/');
}

export function sequenceIndex(segments, sequence) {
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
  const segments = normalizePath(filename).split('/');
  const groupAccessor = groupAccessorOf(segments, 'modules') ?? groupAccessorOf(segments, 'infra');
  if (groupAccessor) return groupAccessor;
  const appIndex = segments.findIndex(
    (segment, index) => segment === 'apps' && segments[index + 2] === 'src',
  );
  return appIndex === -1 ? undefined : `apps/${segments[appIndex + 1]}`;
}

export function literalText(type) {
  return type?.isStringLiteral() ? type.value : undefined;
}

function isDeclaredByPrisma(symbol) {
  return (symbol?.declarations ?? []).some((declaration) =>
    normalizePath(declaration.getSourceFile().fileName).includes(PRISMA_PACKAGES),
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

function unquotedTableName(identifier) {
  const name = identifier.startsWith('"') ? identifier.slice(1, -1) : identifier;
  return name.toLowerCase();
}

function endOfBlockComment(sql, start) {
  const delimiter = /\/\*|\*\//g;
  delimiter.lastIndex = start;
  let depth = 0;
  for (let match = delimiter.exec(sql); match; match = delimiter.exec(sql)) {
    depth += match[0] === '/*' ? 1 : -1;
    if (depth === 0) return delimiter.lastIndex;
  }
  return sql.length;
}

function endOfLineComment(sql, start) {
  const end = sql.indexOf('\n', start);
  return end === -1 ? sql.length : end;
}

function endOfComment(sql, start) {
  if (sql.startsWith('--', start)) return endOfLineComment(sql, start);
  if (sql.startsWith('/*', start)) return endOfBlockComment(sql, start);
  return undefined;
}

function literalOrWordAt(sql, start) {
  LITERAL_OR_WORD.lastIndex = start;
  const match = LITERAL_OR_WORD.exec(sql);
  if (!match) return undefined;
  const [source, dollarTag, body] = match;
  return { source, text: dollarTag ? ` ${withoutComments(body)} ` : source };
}

function withoutComments(sql) {
  let text = '';
  let index = 0;
  while (index < sql.length) {
    const commentEnd = endOfComment(sql, index);
    const token = commentEnd === undefined ? literalOrWordAt(sql, index) : undefined;
    text += commentEnd === undefined ? (token?.text ?? sql[index]) : ' ';
    index = commentEnd ?? index + (token?.source.length ?? 1);
  }
  return text;
}

function splitSources(text) {
  const sources = [''];
  let depth = 0;
  for (const [token] of text.matchAll(SOURCE_TOKEN)) {
    if (token === '(') depth += 1;
    if (token === ')') depth -= 1;
    if (depth < 0 || (depth === 0 && (token === ';' || END_OF_SOURCES.test(token)))) break;
    if (depth === 0 && token === ',') sources.push('');
    else sources[sources.length - 1] += token;
  }
  return sources;
}

function leadingTables(source) {
  const parenthesis = PARENTHESISED_SOURCE.exec(source);
  if (parenthesis) {
    const inner = source.slice(parenthesis[0].length);
    return SUBQUERY.test(inner) ? [] : listedTables(inner);
  }
  const table = TABLE_NAME.exec(source);
  return table ? [unquotedTableName(table[1])] : [];
}

function listedTables(text) {
  return splitSources(text).flatMap(leadingTables);
}

function tablesAfter(leadingWord, following) {
  return LIST_KEYWORDS.has(leadingWord)
    ? listedTables(following)
    : splitSources(following).slice(0, 1).flatMap(leadingTables);
}

function tableReferences(statement) {
  const sql = withoutComments(statement);
  return [...sql.matchAll(TABLE_KEYWORD)].flatMap((match) => {
    const [leadingWord] = match[1].toUpperCase().split(/\s+/);
    const mode = READ_TABLE_KEYWORDS.has(leadingWord) ? 'read' : 'write';
    const following = sql.slice(match.index + match[0].length);
    return tablesAfter(leadingWord, following).map((table) => ({ table, mode }));
  });
}

export function rawSqlTables(sql, defaultMode) {
  const references = tableReferences(sql);
  const writesNoKnownTarget =
    defaultMode === 'write' && !references.some(({ mode }) => mode === 'write');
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
  const typeOf = (node) =>
    checker.getNonNullableType(checker.getTypeAtLocation(services.esTreeNodeToTSNodeMap.get(node)));

  function prismaTypeOf(node) {
    const type = typeOf(node);
    if (isDeclaredByPrisma(type.aliasSymbol)) {
      return { name: type.aliasSymbol.name, typeArguments: type.aliasTypeArguments ?? [] };
    }
    if (!isDeclaredByPrisma(type.symbol)) return undefined;
    return { name: type.symbol.name, typeArguments: checker.getTypeArguments(type) };
  }

  function literalPropertyOf(node, name) {
    const property = checker.getPropertyOfType(typeOf(node), name);
    return literalText(property && checker.getTypeOfSymbol(property));
  }

  return {
    typeNameOf: (node) => typeOf(node).symbol?.name,
    prismaTypeOf,
    literalPropertyOf,
  };
}
