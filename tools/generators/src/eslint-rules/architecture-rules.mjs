import { resolve } from 'node:path';
import { defineConfig } from 'eslint/config';

const WORKSPACE_ROOT = resolve(import.meta.dirname, '../../../..');
const MODULES = 'libs/modules/src';
const TEST_FILES = ['**/*.spec.ts', '**/*.test.ts', '**/e2e/**', '**/testing/**'];
const PRODUCTION_FILES = ['libs/**/*.ts', 'apps/*/src/**/*.ts'];
const ADAPTER_FILES = [
  `${MODULES}/*/infrastructure/**/*.ts`,
  `${MODULES}/*/prisma-*.ts`,
  `${MODULES}/*/*.dispatcher.ts`,
];

const PARAMETER_OWNERS = ':matches(:function, TSMethodSignature, TSEmptyBodyFunctionExpression)';
const BOOLEAN_FLAG = `${PARAMETER_OWNERS} > Identifier.params[typeAnnotation.typeAnnotation.type="TSBooleanKeyword"]`;
const OPTIONAL_BOOLEAN_FLAG = `${PARAMETER_OWNERS} > Identifier.params > TSTypeAnnotation > TSUnionType > TSBooleanKeyword`;
const DEFAULTED_BOOLEAN_FLAG = `${PARAMETER_OWNERS} > AssignmentPattern.params[right.raw=/^(true|false)$/]`;
const ACCESS_DECLARATION =
  ':has(> Decorator[expression.callee.name=/^(Public|Roles|RequirePermission|AnySignedInCaller)$/])';
const ROUTE =
  ':has(> Decorator[expression.callee.name=/^(Get|Post|Put|Patch|Delete|Head|Options|All|Query|Mutation|Subscription|Sse)$/])';
const DIGIT = '(\\\\d|\\[0-9\\])';
const OPEN_GROUP = '(\\((\\?:|\\?<\\w+>)?)?';
const SIGN = '(-|\\[[-+\\\\]+\\])?\\)?\\??';
const TWO_DIGITS = `(${DIGIT}(\\{2\\}|${DIGIT})|0\\[1-9\\]|\\[[0-3]-?[0-3]?\\]${DIGIT})`;
const INTEGER_PATTERN = `^\\^${OPEN_GROUP}${SIGN}${OPEN_GROUP}(0\\|)?(\\[1-9\\])?${DIGIT}[+*]\\)*\\$$`;
const ISO_DATE_PATTERN = `^\\^?${OPEN_GROUP}${DIGIT}(\\{4\\}|${DIGIT}{3})\\)?-${OPEN_GROUP}${TWO_DIGITS}[^{}]{0,14}-${OPEN_GROUP}${TWO_DIGITS}`;
const CONVENTIONS = [
  {
    selector: `ClassDeclaration:not(${ACCESS_DECLARATION}) > ClassBody > MethodDefinition${ROUTE}:not(${ACCESS_DECLARATION})`,
    message:
      'Declare who can call this route: @RequirePermission(), @Roles(), @Public() or @AnySignedInCaller().',
  },
  {
    selector:
      'ClassDeclaration:has(> Decorator[expression.callee.name="Public"]) > ClassBody > MethodDefinition:has(> Decorator[expression.callee.name=/^(Roles|RequirePermission|AnySignedInCaller)$/])',
    message: '@Public() on the class turns this check off. Put @Public() on each public route.',
  },
  {
    selector:
      'NewExpression[callee.name="ParseUUIDPipe"]:not(:has(Property[key.name="version"] > Literal[value="7"]))',
    message: "Ids are UUID v7. Use new ParseUUIDPipe({ version: '7' }).",
  },
  {
    selector: 'Decorator CallExpression[callee.name="Param"] > Identifier[name="ParseUUIDPipe"]',
    message: "A bare ParseUUIDPipe accepts any version. Use new ParseUUIDPipe({ version: '7' }).",
  },
  {
    selector:
      'Decorator CallExpression[callee.name="Param"][arguments.length=1] > Literal[value=/(^id|Id)$/]',
    message: "Validate an id parameter with new ParseUUIDPipe({ version: '7' }).",
  },
  {
    selector: 'Decorator CallExpression[callee.name="Param"][arguments.length=0]',
    message: "Read each path parameter by name: @Param('id', new ParseUUIDPipe({ version: '7' })).",
  },
  {
    selector:
      ':matches(ImportSpecifier[imported.name=/^(ClassSerializerInterceptor|Exclude|Expose)$/], Decorator Identifier[name=/^(Exclude|Expose)$/])',
    message: 'Map to a DTO that does not declare the sensitive field.',
  },
  {
    selector: 'Property[key.name="totalCount"] > UnaryExpression[operator="-"]',
    message: 'Omit totalCount when it is unknown.',
  },
  {
    selector:
      ':matches(Identifier, TSParameterProperty):has(> Decorator[expression.callee.name=/^(Req|Request)$/]):has(TSIntersectionType)',
    message: 'Read the caller with @CurrentUser() from @nestjs-fastify-nx/infra/auth.',
  },
  {
    selector: 'MethodDefinition[kind="constructor"] TSTypeReference > Identifier[name=/Handler$/]',
    message: 'Dispatch through CommandBus or QueryBus. Never inject a handler.',
  },
  {
    selector: `:matches(${BOOLEAN_FLAG}, ${OPTIONAL_BOOLEAN_FLAG}, ${DEFAULTED_BOOLEAN_FLAG})`,
    message:
      'A boolean flag selects between two operations. Write two functions, or name the states.',
  },
  {
    selector: 'MemberExpression[property.name=/^.(execute|query)RawUnsafe$/]',
    message:
      'SQL from a string permits injection. Use the tagged template $executeRaw or $queryRaw.',
  },
  {
    selector:
      'CallExpression[callee.property.name=/^(log|warn|error|debug|verbose|fatal)$/]:matches([callee.object.name="logger"], [callee.object.property.name="logger"])[arguments.0.type=/^(Literal|TemplateLiteral)$/][arguments.1]',
    message: 'Pino drops an argument after the message. Put the fields first.',
  },
  {
    selector:
      'TemplateLiteral > MemberExpression[property.name="message"]:matches([object.type="TSAsExpression"], [object.name=/^(err|error)$/])',
    message: 'The text of an error can hold a secret. Log { err }, or use safeErrorSummary().',
  },
  {
    selector: 'NewExpression[callee.name="Error"] > ObjectExpression > Property[key.name="cause"]',
    message: 'Log the context as fields, then throw the original error.',
  },
  {
    selector: 'MemberExpression[object.name="Prisma"][property.name=/^(raw|sql|join|empty)$/]',
    message:
      'Lint reads the tables of a statement from one template. Write the full SQL in $queryRaw or $executeRaw, and use = ANY(${ids}) for a list.',
  },
  {
    selector: 'Literal[regex.pattern=/\\{8\\}.*\\{4\\}.*\\{12\\}|a-f[^\\]]*\\]\\{36\\}/i]',
    message:
      'Do not write a regular expression for a UUID. Use ParseUUIDPipe, @IsUUID() or isPostgresUuid().',
  },
  {
    selector: `Literal[regex.pattern=/${INTEGER_PATTERN}/]`,
    message:
      'Do not write a regular expression for an integer. Use @IsInt(), z.coerce.number().int() or z.regexes.integer.',
  },
  {
    selector: `Literal[regex.pattern=/${ISO_DATE_PATTERN}/]`,
    message:
      'Do not write a regular expression for an ISO date. Use @IsISO8601(), z.iso.date() or z.iso.datetime().',
  },
  {
    selector: 'CallExpression[callee.property.name=/^.(execute|query)Raw$/]',
    message:
      'Lint reads the tables of a statement from one template. Use $queryRaw and $executeRaw as a template tag.',
  },
  {
    selector:
      ':matches(Decorator > CallExpression[callee.name=/^(InjectQueue|Processor|OnEvent)$/] > Literal, Property[key.name="eventType"] > Literal[value=type(string)])',
    message: 'Use the name from QUEUE_NAMES or DOMAIN_EVENTS. Nothing checks a name in a string.',
  },
  {
    selector:
      'UnaryExpression[operator="void"] > CallExpression[callee.property.name=/^publish(All)?$/]',
    message: 'The transaction can commit before the event is written. Await the publisher.',
  },
];
const PLAIN_ERROR_IN_CONTEXT = {
  selector:
    'ThrowStatement > NewExpression[callee.name=/^(Error|TypeError|RangeError)$/]:not(:has(Identifier[name="unhandled"]))',
  message: 'A plain error becomes a generic 500. Throw DomainException with a kind.',
};
const CRON_OUTSIDE_A_TASK = {
  selector: 'Decorator[expression.callee.name="Cron"]',
  message:
    'Each replica runs this cron. Put it in apps/scheduler/src/app/tasks/<name>.task.ts, behind LeaderJobRunner.',
};
const TIMER_IN_SCHEDULER = {
  selector: 'Decorator[expression.callee.name=/^(Interval|Timeout)$/]',
  message: 'A scheduled job uses @Cron in a task file, behind LeaderJobRunner.',
};
const DYNAMIC_IMPORT = {
  selector: 'ImportExpression',
  message: 'The import rules do not read a dynamic import. Use a static import.',
};
const API_CONVENTIONS = [...CONVENTIONS, CRON_OUTSIDE_A_TASK];
const DEFAULT_CONVENTIONS = [...API_CONVENTIONS, DYNAMIC_IMPORT];
const PRIVATE_NAME = '/(Handler|Repository|_REPOSITORY(_PORT)?)$/';
const PRIVATE_EXPORTS = [
  {
    selector: `Property[key.name="exports"] Identifier[name=${PRIVATE_NAME}]`,
    message:
      'Handlers and repositories are private to their context. Publish a port in contract/ or a domain event instead.',
  },
  {
    selector:
      'Property[key.name="exports"]:matches(:not([value.type="ArrayExpression"]), :has(SpreadElement))',
    message: 'List each export of a module by name, so lint can read it.',
  },
];
const PRIVATE_BARREL_EXPORTS = [
  {
    selector: `ExportSpecifier:matches([local.name=${PRIVATE_NAME}], [exported.name=${PRIVATE_NAME}])`,
    message: 'Handlers and repositories are private to their context.',
  },
  {
    selector: 'ExportAllDeclaration',
    message: 'A barrel names each export. A wildcard publishes private files.',
  },
];
const HTTP_CALL =
  'CallExpression:matches([callee.name="fetch"], [callee.object.name="globalThis"][callee.property.name="fetch"])';
const HTTP_CALL_IN_CONTEXT = {
  selector: HTTP_CALL,
  message: 'Only an adapter in infrastructure/ calls an external service. Inject a port.',
};
const HTTP_CALL_IN_LISTENER = {
  selector: HTTP_CALL,
  message: 'A listener holds a slot of the outbox relay. Add a job to a queue for slow work.',
};
const HTTP_CALL_IN_COMPOSITION = {
  selector: HTTP_CALL,
  message:
    'A composition lib does not call an external service. Dispatch to the context that does.',
};
const LISTENER_OPTIONS = Object.entries({ async: true, promisify: true, suppressErrors: false })
  .map(([name, value]) => `:has(> Property[key.name="${name}"][value.value=${String(value)}])`)
  .join('');
const LISTENER_HIDES_ITS_ERRORS = {
  selector: `Decorator > CallExpression[callee.name="OnEvent"]:not(:has(> ObjectExpression${LISTENER_OPTIONS}))`,
  message:
    'The relay does not see an error of this listener, so the event is lost. Add { async: true, promisify: true, suppressErrors: false }.',
};
const QUERY_OUTSIDE_AN_ADAPTER = {
  selector:
    'MemberExpression[property.name=/^(writeTarget|readTarget|runTenantScoped|withTenantContext)$/]',
  message:
    'Only a repository queries the database. Outside a repository, PrismaService opens a transaction or a tenant scope.',
};
const PACKAGE_REEXPORT = {
  selector: 'ExportNamedDeclaration[source.value=/^[^.]/]',
  message: 'Import the name from its package. A new name hides it from the import rules.',
};
const REPOSITORY_TYPE = '[typeName.name=/(Repository(Port)?|^PrismaService)$/]';
const REPLACED_DATABASE = [
  {
    selector:
      'CallExpression[callee.object.name="vi"][callee.property.name=/^(mock|doMock)$/]:matches([arguments.0.value=/^(\\.|@nestjs-fastify-nx\\/|@prisma\\/)/], [arguments.0.type="ImportExpression"])',
    message:
      'A spec that replaces a file of the project tests the replacement. Run the context with createModuleHarness().',
  },
  {
    selector: `:matches(TSAsExpression, TSSatisfiesExpression) > :matches(TSTypeReference${REPOSITORY_TYPE}, TSTypeReference[typeName.name=/^(Partial|Pick|Omit|Mocked)$/]:has(TSTypeReference${REPOSITORY_TYPE}))`,
    message: 'A fake repository does not run the SQL. Run the context with createModuleHarness().',
  },
  {
    selector: `VariableDeclarator[init.type="ObjectExpression"] > Identifier.id TSTypeReference${REPOSITORY_TYPE}`,
    message: 'A fake repository does not run the SQL. Run the context with createModuleHarness().',
  },
  {
    selector: 'ClassDeclaration > TSClassImplements[expression.name=/Repository(Port)?$/]',
    message: 'A fake repository does not run the SQL. Run the context with createModuleHarness().',
  },
];
const CONTEXT_CONVENTIONS = [
  ...DEFAULT_CONVENTIONS,
  HTTP_CALL_IN_CONTEXT,
  PLAIN_ERROR_IN_CONTEXT,
  QUERY_OUTSIDE_AN_ADAPTER,
  PACKAGE_REEXPORT,
];
const LANGUAGE_GLOBALS = {
  AbortController: 'readonly',
  AbortSignal: 'readonly',
  Buffer: 'readonly',
  URL: 'readonly',
  URLSearchParams: 'readonly',
  globalThis: 'off',
};

function restrict(name, files, syntax) {
  return {
    name: `architecture/${name}`,
    basePath: WORKSPACE_ROOT,
    files,
    ignores: TEST_FILES,
    rules: { 'no-restricted-syntax': ['error', ...syntax] },
  };
}

export const architectureRules = defineConfig([
  {
    name: 'architecture/no-suppression',
    basePath: WORKSPACE_ROOT,
    files: ['**/*.ts'],
    linterOptions: { noInlineConfig: true },
    rules: {
      '@typescript-eslint/ban-ts-comment': [
        'error',
        { 'ts-expect-error': true, 'ts-ignore': true, 'ts-nocheck': true },
      ],
      'no-warning-comments': ['error', { terms: ['todo', 'fixme', 'xxx'], location: 'anywhere' }],
    },
  },
  {
    name: 'architecture/structured-logs',
    basePath: WORKSPACE_ROOT,
    files: PRODUCTION_FILES,
    ignores: TEST_FILES,
    rules: { 'no-console': 'error' },
  },
  {
    name: 'architecture/functions',
    basePath: WORKSPACE_ROOT,
    files: PRODUCTION_FILES,
    ignores: TEST_FILES,
    rules: {
      'max-params': ['error', { max: 4 }],
      'max-depth': ['error', { max: 3 }],
      'max-lines-per-function': ['error', { max: 50, skipBlankLines: true, skipComments: true }],
      'no-nested-ternary': 'error',
      'no-param-reassign': 'error',
    },
  },
  {
    name: 'architecture/globals',
    basePath: WORKSPACE_ROOT,
    files: [`${MODULES}/**/*.ts`, 'libs/composition/*/src/**/*.ts'],
    ignores: [...TEST_FILES, ...ADAPTER_FILES, `${MODULES}/*/presentation/multipart/*.ts`],
    languageOptions: { globals: LANGUAGE_GLOBALS },
    rules: { 'no-undef': 'error' },
  },
  restrict('conventions', PRODUCTION_FILES, DEFAULT_CONVENTIONS),
  restrict(
    'scheduler',
    ['apps/scheduler/src/**/*.ts'],
    [...DEFAULT_CONVENTIONS, TIMER_IN_SCHEDULER],
  ),
  restrict('api', ['apps/api/src/**/*.ts'], API_CONVENTIONS),
  restrict(
    'cron',
    ['apps/scheduler/src/app/tasks/*.task.ts'],
    [...CONVENTIONS, DYNAMIC_IMPORT, TIMER_IN_SCHEDULER],
  ),
  restrict('context', [`${MODULES}/**/*.ts`], CONTEXT_CONVENTIONS),
  restrict('adapter', ADAPTER_FILES, DEFAULT_CONVENTIONS),
  restrict(
    'listener',
    [`${MODULES}/**/*.listener.ts`],
    [
      ...DEFAULT_CONVENTIONS,
      HTTP_CALL_IN_LISTENER,
      LISTENER_HIDES_ITS_ERRORS,
      QUERY_OUTSIDE_AN_ADAPTER,
    ],
  ),
  restrict('module', [`${MODULES}/**/*.module.ts`], [...CONTEXT_CONVENTIONS, ...PRIVATE_EXPORTS]),
  restrict(
    'barrel',
    [`${MODULES}/*/index.ts`],
    [...CONTEXT_CONVENTIONS, ...PRIVATE_BARREL_EXPORTS],
  ),
  restrict(
    'composition',
    ['libs/composition/*/src/**/*.ts'],
    [...DEFAULT_CONVENTIONS, HTTP_CALL_IN_COMPOSITION],
  ),
  {
    name: 'architecture/context-specs',
    basePath: WORKSPACE_ROOT,
    files: [`${MODULES}/**/*.spec.ts`, `${MODULES}/**/testing/**/*.ts`],
    rules: { 'no-restricted-syntax': ['error', ...REPLACED_DATABASE] },
  },
]);
