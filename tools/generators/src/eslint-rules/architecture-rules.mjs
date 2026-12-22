import { resolve } from 'node:path';
import { defineConfig } from 'eslint/config';

const WORKSPACE_ROOT = resolve(import.meta.dirname, '../../../..');
const MODULES = 'libs/modules/src';
const TEST_FILES = [
  '**/*.spec.ts',
  '**/*.test.ts',
  '**/*.integration.ts',
  '**/e2e/**',
  '**/testing/**',
  '**/in-memory-*.ts',
  '**/mock-*.ts',
];
const PRODUCTION_FILES = ['libs/**/*.ts', 'apps/*/src/**/*.ts'];

const HTTP_NAMES = [
  'HttpException',
  'HttpStatus',
  'BadGatewayException',
  'BadRequestException',
  'ConflictException',
  'ForbiddenException',
  'GatewayTimeoutException',
  'GoneException',
  'InternalServerErrorException',
  'MethodNotAllowedException',
  'NotAcceptableException',
  'NotFoundException',
  'NotImplementedException',
  'PayloadTooLargeException',
  'PreconditionFailedException',
  'RequestTimeoutException',
  'ServiceUnavailableException',
  'UnauthorizedException',
  'UnprocessableEntityException',
  'UnsupportedMediaTypeException',
];

const DECORATORS = [
  {
    name: '@nestjs/swagger',
    message: 'Use Swagger decorators only in presentation DTOs and controllers.',
  },
  { name: 'class-validator', message: 'Use class-validator only in presentation DTO files.' },
];
const HTTP = [
  {
    name: '@nestjs/common',
    importNames: HTTP_NAMES,
    message: 'Throw DomainException with a kind. Only the transport assigns an HTTP status.',
  },
  { name: 'fastify', message: 'Only the presentation layer knows the HTTP server.' },
];
const DIRECT_DELIVERY = [
  ...['@nestjs/bullmq', 'bullmq', '@nestjs/event-emitter'].map((name) => ({
    name,
    message:
      'A direct emit or enqueue is lost on rollback. Publish a domain event through EVENT_PUBLISHER_PORT, or add a dispatcher.',
  })),
  {
    name: '@nestjs/cqrs',
    importNames: ['EventBus', 'EventsHandler', 'EventPublisher'],
    message: 'The in-memory EventBus loses events. Publish through EVENT_PUBLISHER_PORT.',
  },
];
const DATABASE = [
  {
    name: '@nestjs-fastify-nx/infra/database',
    message: 'A controller or DTO does not use the database. Dispatch a command or a query.',
  },
];

const DATABASE_IN_COMPOSITION = [
  {
    name: '@nestjs-fastify-nx/infra/database',
    message: 'A composition lib does not use the database. Dispatch to the context that owns it.',
  },
];

const OUTER_LAYERS = {
  regex: String.raw`^\.{1,2}/(?:.*/)?(?:infrastructure|presentation)(?:/|$)`,
  message: 'The application layer depends on ports, not on infrastructure or presentation.',
};
const ADAPTERS = {
  regex: String.raw`^\.{1,2}/(?:.*/)?(?:infrastructure/|prisma-)`,
  message: 'The presentation layer dispatches through the bus and does not import an adapter.',
};
const PRESENTATION = {
  regex: String.raw`^\.{1,2}/(?:.*/)?presentation(?:/|$)`,
  message: 'An adapter does not depend on the presentation layer.',
};
const DOMAIN_PACKAGES = {
  regex: String.raw`^(?!\.{1,2}/|node:|@nestjs-fastify-nx/(?:core|contracts|shared)$)`,
  message: 'A domain file imports only node:, core, contracts, shared and files of its own domain.',
};
const DOMAIN_LAYERS = {
  regex: String.raw`^\.{1,2}/(?:.*/)?(?:application|infrastructure|presentation|contract)(?:/|$)`,
  message: 'The domain layer does not depend on another layer.',
};

const SLOW_CLIENTS = {
  regex: String.raw`^(?:axios|undici|nodemailer|@nestjs/axios|@aws-sdk/.+|(?:node:)?https?|@nestjs-fastify-nx/infra/storage)$`,
  message: 'A listener holds a slot of the outbox relay. Add a job to a queue for slow work.',
};

const PARAMETER_OWNERS = ':matches(:function, TSMethodSignature, TSEmptyBodyFunctionExpression)';
const BOOLEAN_FLAG = `${PARAMETER_OWNERS} > Identifier.params[typeAnnotation.typeAnnotation.type="TSBooleanKeyword"]`;
const DEFAULTED_BOOLEAN_FLAG = `${PARAMETER_OWNERS} > AssignmentPattern.params[right.raw=/^(true|false)$/]`;
const CLIENT_OWNER_CONVENTIONS = [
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
    selector: 'Identifier[name=/^(ClassSerializerInterceptor|Exclude|Expose)$/]',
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
    selector: `:matches(${BOOLEAN_FLAG}, ${DEFAULTED_BOOLEAN_FLAG})`,
    message:
      'A boolean flag selects between two operations. Write two functions, or name the states.',
  },
  {
    selector: 'MemberExpression[property.name=/^.(execute|query)RawUnsafe$/]',
    message:
      'SQL from a string permits injection. Use the tagged template $executeRaw or $queryRaw.',
  },
  {
    selector: 'MemberExpression[object.name="Prisma"][property.name="raw"]',
    message: 'Prisma.raw() puts an unescaped string in the SQL. Use a tagged template.',
  },
];
const CONVENTIONS = [
  ...CLIENT_OWNER_CONVENTIONS,
  {
    selector:
      'MemberExpression[property.name=/^(db|dbRead)$/]:matches([object.name="prisma"], [object.property.name="prisma"]):not(CallExpression > .arguments)',
    message:
      'The raw client ignores the active transaction. Use writeTarget(), readTarget() or transaction().',
  },
];
const PRIVATE_EXPORTS = {
  selector: 'Property[key.name="exports"] Identifier[name=/_REPOSITORY(_PORT)?$/]',
  message:
    'A repository is private to its context. Publish a port in contract/ or a domain event instead.',
};
const PRIVATE_BARREL_EXPORTS = {
  selector: 'ExportSpecifier[exported.name=/(Handler|Repository|_REPOSITORY(_PORT)?)$/]',
  message: 'Handlers and repositories are private to their context.',
};
const HTTP_CALL = {
  selector: 'CallExpression[callee.name="fetch"]',
  message: SLOW_CLIENTS.message,
};
const NO_LAYER_HERE = {
  selector: 'Program',
  message:
    'A composition lib only wires routes and dispatches. Move this logic to the context that owns it.',
};

function restrict(name, files, { ignores = [], paths, patterns = [], syntax }) {
  return {
    name: `architecture/${name}`,
    basePath: WORKSPACE_ROOT,
    files,
    ignores: [...TEST_FILES, ...ignores],
    rules: {
      ...(paths ? { 'no-restricted-imports': ['error', { paths, patterns }] } : {}),
      ...(syntax ? { 'no-restricted-syntax': ['error', ...syntax] } : {}),
    },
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
    ignores: [...TEST_FILES, 'apps/migration/**'],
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
  restrict('conventions', PRODUCTION_FILES, { syntax: CONVENTIONS }),
  restrict('client-owner', ['libs/infra/src/database/**/*.ts'], {
    syntax: CLIENT_OWNER_CONVENTIONS,
  }),
  restrict('infra', ['libs/infra/src/**/*.ts'], {
    ignores: ['**/*.controller.ts'],
    paths: DECORATORS,
  }),
  restrict('core', ['libs/core/src/**/*.ts'], { paths: [...DECORATORS, ...HTTP] }),
  restrict('operation', [`${MODULES}/**/*.ts`], {
    paths: [...DECORATORS, ...HTTP, ...DIRECT_DELIVERY],
    patterns: [OUTER_LAYERS],
  }),
  restrict('domain', [`${MODULES}/*/domain/**/*.ts`], {
    paths: [],
    patterns: [DOMAIN_PACKAGES, DOMAIN_LAYERS],
  }),
  restrict('listener', [`${MODULES}/**/*.listener.ts`], {
    paths: [...DECORATORS, ...HTTP],
    patterns: [OUTER_LAYERS, SLOW_CLIENTS],
    syntax: [...CONVENTIONS, HTTP_CALL],
  }),
  restrict(
    'adapter',
    [
      `${MODULES}/*/infrastructure/**/*.ts`,
      `${MODULES}/*/prisma-*.ts`,
      `${MODULES}/*/*.dispatcher.ts`,
    ],
    { paths: [...DECORATORS, ...HTTP], patterns: [PRESENTATION] },
  ),
  restrict(
    'presentation',
    [`${MODULES}/*/presentation/**/*.ts`, `${MODULES}/*/*.controller.ts`, `${MODULES}/*/*.dto.ts`],
    { paths: [...DATABASE, ...DIRECT_DELIVERY], patterns: [ADAPTERS] },
  ),
  restrict('module', [`${MODULES}/**/*.module.ts`], {
    paths: DECORATORS,
    syntax: [...CONVENTIONS, PRIVATE_EXPORTS],
  }),
  restrict('barrel', [`${MODULES}/*/index.ts`], {
    paths: DECORATORS,
    syntax: [...CONVENTIONS, PRIVATE_BARREL_EXPORTS],
  }),
  restrict('composition', ['libs/composition/*/src/**/*.ts'], { paths: DATABASE_IN_COMPOSITION }),
  restrict('composition-layers', ['libs/composition/*/src/{domain,application}/**/*.ts'], {
    syntax: [NO_LAYER_HERE],
  }),
]);
