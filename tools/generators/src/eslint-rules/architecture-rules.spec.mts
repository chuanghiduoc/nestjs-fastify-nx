import { fileURLToPath } from 'node:url';
import { ESLint, type Linter } from 'eslint';
import tseslint from 'typescript-eslint';
import { architectureRules } from './architecture-rules.mjs';

const WORKSPACE_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const CTX = 'libs/modules/src/orders';
const CONFIG_LOAD_TIMEOUT_MS = 60_000;

const isolated = new ESLint({
  cwd: WORKSPACE_ROOT,
  overrideConfigFile: true,
  overrideConfig: [
    {
      files: ['**/*.ts'],
      languageOptions: { parser: tseslint.parser },
      plugins: { '@typescript-eslint': tseslint.plugin },
    },
    ...architectureRules,
  ],
});

async function reportedRules(filePath: string, code: string): Promise<(string | null)[]> {
  const [result] = await isolated.lintText(code, { filePath: `${WORKSPACE_ROOT}${filePath}` });
  return result.messages.map(({ ruleId }) => ruleId);
}

const SYNTAX = 'no-restricted-syntax';
const UNDEFINED_NAME = 'no-undef';

const LISTENER_OPTIONS = 'async: true, promisify: true, suppressErrors: false';

const REJECTED: [string, string, string, string][] = [
  ...['', ', { async: true, suppressErrors: false }', ', { async: true, promisify: true }'].map(
    (options): [string, string, string, string] => [
      `a listener that hides its errors: @OnEvent(name${options})`,
      `${CTX}/order-created.listener.ts`,
      `class L { @OnEvent(DOMAIN_EVENTS.USERS_REGISTERED${options}) handle() {} }`,
      SYNTAX,
    ],
  ),
  ...["fetch('https://carrier.example')", 'this.prisma.readTarget()'].map(
    (call): [string, string, string, string] => [
      `${call} in a module`,
      `${CTX}/orders.module.ts`,
      `@Module({ providers: [{ provide: A, useFactory: () => ${call} }] }) class M {}`,
      SYNTAX,
    ],
  ),
  [
    'a plain error in a module',
    `${CTX}/orders.module.ts`,
    "class M { onModuleInit() { throw new Error('No carrier'); } }",
    SYNTAX,
  ],
  [
    'an HTTP call in a barrel',
    `${CTX}/index.ts`,
    "export const rates = () => fetch('https://carrier.example');",
    SYNTAX,
  ],
  [
    'a package that a context exports under another name',
    `${CTX}/application/commands/create-order.ts`,
    "export { EventBus as Command } from '@nestjs/cqrs';",
    SYNTAX,
  ],
  [
    'an event that the transaction does not wait for',
    `${CTX}/application/commands/create-order.ts`,
    'class H { execute() { void this.events.publish(event); } }',
    SYNTAX,
  ],
  [
    'an HTTP call in a listener',
    `${CTX}/order-created.listener.ts`,
    "class L { async handle() { await fetch('https://carrier.example'); } }",
    SYNTAX,
  ],
  [
    'a handler injected in a controller',
    `${CTX}/orders.controller.ts`,
    'class C { constructor(private readonly h: CreateOrderHandler) {} }',
    SYNTAX,
  ],
  [
    'SQL from a string in a repository',
    `${CTX}/infrastructure/repositories/prisma-order.repository.ts`,
    'class R { f(sql: string) { return this.prisma.writeTarget().$queryRawUnsafe(sql); } }',
    SYNTAX,
  ],
  [
    'SQL from a string in the database folder',
    'libs/infra/src/database/lib/orders.ts',
    'class R { f(sql: string) { return this.client.$executeRawUnsafe(sql); } }',
    SYNTAX,
  ],
  [
    'an SQL fragment from a string',
    `${CTX}/infrastructure/repositories/prisma-order.repository.ts`,
    'const column = Prisma.raw(name);',
    SYNTAX,
  ],
  [
    'an SQL fragment built outside the statement',
    `${CTX}/infrastructure/repositories/prisma-order.repository.ts`,
    'const filter = Prisma.sql`AND "status" = ${status}`;',
    SYNTAX,
  ],
  [
    'an SQL fragment built in the database folder',
    'libs/infra/src/database/lib/orders.ts',
    'const list = Prisma.join(ids);',
    SYNTAX,
  ],
  [
    'an SQL object passed to $queryRaw',
    `${CTX}/infrastructure/repositories/prisma-order.repository.ts`,
    'class R { f(statement: Sql) { return this.prisma.writeTarget().$queryRaw(statement); } }',
    SYNTAX,
  ],
  [
    'an SQL object passed to $executeRaw',
    `${CTX}/infrastructure/repositories/prisma-order.repository.ts`,
    'class R { f(statement: Sql) { return this.prisma.writeTarget().$executeRaw(statement); } }',
    SYNTAX,
  ],
  ...[
    "vi.mock('../infrastructure/prisma-order.repository');",
    "vi.doMock('@nestjs-fastify-nx/infra/database', () => ({}));",
    "vi.mock(import('./create-order'));",
    'const prisma = { db: {} } as unknown as PrismaService;',
    'const orders = { save: vi.fn() } as OrderRepositoryPort;',
    'const orders: OrderRepositoryPort = { save: vi.fn() };',
    'const orders = { save: vi.fn() } satisfies Partial<OrderRepositoryPort>;',
    'class InMemoryOrderRepository implements OrderRepositoryPort {}',
    'class OrdersDouble implements OrderRepositoryPort {}',
  ].map((code): [string, string, string, string] => [
    `a spec that replaces the database: ${code}`,
    `${CTX}/orders.integration.spec.ts`,
    code,
    SYNTAX,
  ]),
  [
    'a repository in memory in the testing folder',
    `${CTX}/testing/in-memory-order-repository.ts`,
    'export class InMemoryOrderRepository implements OrderRepositoryPort {}',
    SYNTAX,
  ],
  ['a wildcard export in a barrel', `${CTX}/index.ts`, "export * from './create-order';", SYNTAX],
  [
    'a handler in a barrel under another name',
    `${CTX}/index.ts`,
    "export { CreateOrderHandler as CreateOrder } from './create-order';",
    SYNTAX,
  ],
  [
    'an exported repository class',
    `${CTX}/orders.module.ts`,
    '@Module({ exports: [PrismaOrderRepository] }) class M {}',
    SYNTAX,
  ],
  [
    'an exported handler class',
    `${CTX}/orders.module.ts`,
    '@Module({ exports: [CreateOrderHandler] }) class M {}',
    SYNTAX,
  ],
  [
    'module exports kept in a variable',
    `${CTX}/orders.module.ts`,
    'const shared = [ORDER_REPOSITORY]; @Module({ exports: shared }) class M {}',
    SYNTAX,
  ],
  [
    'module exports spread from a variable',
    `${CTX}/orders.module.ts`,
    'const shared = [ORDER_REPOSITORY]; @Module({ exports: [...shared] }) class M {}',
    SYNTAX,
  ],
  [
    'an HTTP call through globalThis in a listener',
    `${CTX}/order-created.listener.ts`,
    "class L { async handle() { await globalThis.fetch('https://carrier.example'); } }",
    SYNTAX,
  ],
  [
    'an HTTP call in a file outside infrastructure',
    `${CTX}/track-parcel.ts`,
    "export const track = () => fetch('https://carrier.example');",
    SYNTAX,
  ],
  [
    'a dynamic import in a handler',
    `${CTX}/application/commands/create-order.ts`,
    "const load = () => import('bullmq');",
    SYNTAX,
  ],
  [
    'a dynamic import in a scheduled task',
    'apps/scheduler/src/app/tasks/order-cleanup.task.ts',
    "const load = () => import('bullmq');",
    SYNTAX,
  ],
  [
    'a boolean flag that can be undefined',
    'libs/shared/src/lib/orders.ts',
    'function f(id: string, includeDeleted: boolean | undefined) {}',
    SYNTAX,
  ],
  [
    'all path parameters in one object',
    `${CTX}/orders.controller.ts`,
    'class C { f(@Param() params: { id: string }) {} }',
    SYNTAX,
  ],
  [
    'a cron in a context',
    `${CTX}/purge-orders.ts`,
    "class S { @Cron('0 3 * * *') purge() {} }",
    SYNTAX,
  ],
  [
    'a cron in the API',
    'apps/api/src/orders.ts',
    "class S { @Cron('0 3 * * *') purge() {} }",
    SYNTAX,
  ],
  [
    'a cron in the scheduler outside a task file',
    'apps/scheduler/src/app/tasks/orders.ts',
    "class S { @Cron('0 3 * * *') purge() {} }",
    SYNTAX,
  ],
  [
    'an interval in a task file',
    'apps/scheduler/src/app/tasks/order-cleanup.task.ts',
    'class S { @Interval(1000) purge() {} }',
    SYNTAX,
  ],
  [
    'a boolean flag in a function',
    'libs/shared/src/lib/orders.ts',
    'function f(id: string, includeDeleted: boolean) {}',
    SYNTAX,
  ],
  [
    'an optional boolean flag in a method',
    `${CTX}/create-order.ts`,
    'class S { f(id: string, includeDeleted?: boolean) {} }',
    SYNTAX,
  ],
  [
    'a boolean flag with a default',
    'apps/api/src/orders.ts',
    'const f = (id: string, includeDeleted = false) => id;',
    SYNTAX,
  ],
  [
    'a boolean flag in a port',
    `${CTX}/order-repository.port.ts`,
    'interface P { find(id: string, includeDeleted: boolean): Promise<Order>; }',
    SYNTAX,
  ],
  [
    'an exported repository token',
    `${CTX}/orders.module.ts`,
    '@Module({ exports: [ORDER_REPOSITORY] }) class M {}',
    SYNTAX,
  ],
  [
    'a handler in a barrel',
    `${CTX}/index.ts`,
    "export { CreateOrderHandler } from './create-order';",
    SYNTAX,
  ],
  [
    'a repository in a barrel',
    `${CTX}/index.ts`,
    "export { ORDER_REPOSITORY } from './order-repository.port';",
    SYNTAX,
  ],
  [
    'a bare UUID pipe',
    `${CTX}/orders.controller.ts`,
    "class C { f(@Param('id', ParseUUIDPipe) id: string) {} }",
    SYNTAX,
  ],
  [
    'a UUID pipe of any version',
    `${CTX}/orders.controller.ts`,
    "class C { f(@Param('id', new ParseUUIDPipe()) id: string) {} }",
    SYNTAX,
  ],
  [
    'an id parameter without a pipe',
    `${CTX}/orders.controller.ts`,
    "class C { f(@Param('orderId') id: string) {} }",
    SYNTAX,
  ],
  [
    'the user read from the request',
    `${CTX}/orders.controller.ts`,
    'class C { f(@Req() req: FastifyRequest & { user: U }) {} }',
    SYNTAX,
  ],
  [
    'redaction with a serializer',
    `${CTX}/orders.dto.ts`,
    'class D { @Exclude() secret!: string; }',
    SYNTAX,
  ],
  [
    'a field that a namespace decorator hides',
    `${CTX}/orders.dto.ts`,
    'class D { @transformer.Expose() secret!: string; }',
    SYNTAX,
  ],
  [
    'an interceptor that hides fields',
    `${CTX}/orders.controller.ts`,
    "import { ClassSerializerInterceptor } from '@nestjs/common'; const i = new ClassSerializerInterceptor(reflector);",
    SYNTAX,
  ],
  ['a negative total', `${CTX}/list-orders.ts`, 'const page = { totalCount: -1 };', SYNTAX],
  [
    'a regular expression for a UUID',
    `${CTX}/domain/entities/order.entity.ts`,
    'const ORDER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;',
    SYNTAX,
  ],
  [
    'a regular expression with a UUID inside it',
    `${CTX}/orders.dto.ts`,
    'const KEY = /^orders\\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\\.pdf$/;',
    SYNTAX,
  ],
  [
    'a regular expression with a repeated group of a UUID',
    `${CTX}/orders.dto.ts`,
    'const NAME = /^order-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;',
    SYNTAX,
  ],
  [
    'a regular expression for the characters of a UUID',
    `${CTX}/orders.dto.ts`,
    'const ORDER_ID = /^[0-9a-f-]{36}$/i;',
    SYNTAX,
  ],
  [
    'a regular expression for an integer',
    'apps/api/src/orders.ts',
    'const isQuantity = (value: string) => /^\\d+$/.test(value);',
    SYNTAX,
  ],
  [
    'a regular expression for a signed integer',
    'libs/shared/src/lib/quantity.ts',
    'const QUANTITY = /^-?[0-9]+$/;',
    SYNTAX,
  ],
  ...['^[1-9]\\d*$', '^(?:0|[1-9]\\d*)$', '^(0|[1-9][0-9]*)$', '^[+-]?\\d+$', '^(-?\\d+)$'].map(
    (pattern): [string, string, string, string] => [
      `the integer pattern ${pattern}`,
      'libs/shared/src/lib/quantity.ts',
      `const QUANTITY = /${pattern}/;`,
      SYNTAX,
    ],
  ),
  ...[
    '^\\d{4}-\\d{2}-\\d{2}$',
    '^[0-9]{4}-[0-9]{2}-[0-9]{2}T',
    '^\\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\\d|3[01])$',
    '^(?<year>\\d{4})-(?<month>\\d{2})-(?<day>\\d{2})$',
    '^\\d\\d\\d\\d-\\d\\d-\\d\\d',
  ].map((pattern): [string, string, string, string] => [
    `the date pattern ${pattern}`,
    `${CTX}/orders.dto.ts`,
    `const DAY = /${pattern}/;`,
    SYNTAX,
  ]),
  [
    'a raw client in an app after the general rules',
    'apps/api/src/orders.ts',
    "class C { f(@Param('id') id: string) {} }",
    SYNTAX,
  ],
  [
    'five parameters',
    'libs/shared/src/lib/orders.ts',
    'function f(a: A, b: B, c: C, d: D, e: E) {}',
    'max-params',
  ],
  [
    'five injected dependencies',
    `${CTX}/create-order.ts`,
    'class H { constructor(private a: A, private b: B, private c: C, private d: D, private e: E) {} }',
    'max-params',
  ],
  [
    'four nested blocks',
    'apps/api/src/orders.ts',
    'function f() { if (a) { for (const b of c) { try { if (d) { g(); } } finally { h(); } } } }',
    'max-depth',
  ],
  [
    'a function longer than fifty lines',
    'libs/infra/src/redis/lib/redis.ts',
    `function f() {\n${'  g();\n'.repeat(50)}}`,
    'max-lines-per-function',
  ],
  [
    'a nested ternary',
    'apps/worker/src/orders.ts',
    'const x = a ? b : c ? d : e;',
    'no-nested-ternary',
  ],
  [
    'an assignment to a parameter',
    `${CTX}/create-order.ts`,
    'function f(total: number) { total = 1; }',
    'no-param-reassign',
  ],
  ['a console call', `${CTX}/create-order.ts`, "console.log('x');", 'no-console'],
  ['a TODO', `${CTX}/create-order.ts`, '// TODO: later', 'no-warning-comments'],
  [
    'a suppressed type error',
    `${CTX}/create-order.ts`,
    '// @ts-expect-error because of the library\nconst x: string = 1;',
    '@typescript-eslint/ban-ts-comment',
  ],
  [
    'the console in the migration CLI',
    'apps/migration/src/main.ts',
    "console.log('x');",
    'no-console',
  ],
  [
    'a REST route that does not declare its access',
    `${CTX}/orders.controller.ts`,
    "@Controller('orders') class C { @Get() list() {} }",
    SYNTAX,
  ],
  [
    'a permission on a route of a public controller',
    `${CTX}/orders.controller.ts`,
    "@Public() @Controller('orders') class C { @Get() @RequirePermission('order:read') list() {} }",
    SYNTAX,
  ],
  [
    'a GraphQL operation that does not declare its access',
    'apps/api/src/graphql/resolvers/order.resolver.ts',
    '@Resolver() class R { @Query(() => Order) order() {} }',
    SYNTAX,
  ],
  [
    'a log with the message before the fields',
    `${CTX}/create-order.ts`,
    "class C { f(err: Error) { this.logger.error('Order failed', err); } }",
    SYNTAX,
  ],
  [
    'the text of an error inside a log message',
    `${CTX}/create-order.ts`,
    'class C { f(err: unknown) { this.logger.warn(`Order failed: ${(err as Error).message}`); } }',
    SYNTAX,
  ],
  [
    'an error wrapped only to add context',
    `${CTX}/create-order.ts`,
    "try { f(); } catch (err) { throw new Error('Order failed', { cause: err }); }",
    SYNTAX,
  ],
  [
    'a rule disabled inline',
    `${CTX}/create-order.ts`,
    "// eslint-disable-next-line no-console\nconsole.log('x');",
    'no-console',
  ],
];

const COMPOSITION = 'libs/composition/admin/src';

REJECTED.push(
  [
    'an HTTP call in a composition lib',
    `${COMPOSITION}/orders.service.ts`,
    "export const track = () => fetch('https://carrier.example');",
    SYNTAX,
  ],
  ...['writeTarget()', 'readTarget()', 'runTenantScoped(find)', 'withTenantContext(find)'].map(
    (call): [string, string, string, string] => [
      `a query through ${call} in a handler`,
      `${CTX}/application/commands/create-order.ts`,
      `class H { execute() { return this.prisma.${call}; } }`,
      SYNTAX,
    ],
  ),
  ...['process.env', 'globalThis.fetch', 'setInterval(f, 1)', 'new WebSocket(url)'].map(
    (code): [string, string, string, string] => [
      `the runtime global ${code} in a handler`,
      `${CTX}/application/commands/create-order.ts`,
      `export const read = (f: () => void, url: string) => ${code};`,
      UNDEFINED_NAME,
    ],
  ),
  [
    'a plain error in a handler',
    `${CTX}/application/commands/create-order.ts`,
    "class H { execute() { throw new Error('The order is closed'); } }",
    SYNTAX,
  ],
  ...["constructor(@InjectQueue('orders') q: Queue) {}", "@OnEvent('orders.paid') handle() {}"].map(
    (member): [string, string, string, string] => [
      `a name in a string: ${member}`,
      `${CTX}/order-created.listener.ts`,
      `class L { ${member} }`,
      SYNTAX,
    ],
  ),
  [
    'an event type in a string',
    `${CTX}/application/commands/create-order.ts`,
    "const event = { eventType: 'orders.paid' };",
    SYNTAX,
  ],
  [
    'a production file with the name of a test double',
    `${CTX}/infrastructure/adapters/in-memory-orders.adapter.ts`,
    "console.log('x');",
    'no-console',
  ],
  [
    'a server-sent events route that does not declare its access',
    `${CTX}/orders.controller.ts`,
    "@Controller('orders') class C { @Sse('stream') stream() {} }",
    SYNTAX,
  ],
);

const ACCEPTED: [string, string, string][] = [
  [
    'a query that selects the event type',
    `${CTX}/infrastructure/repositories/prisma-order.repository.ts`,
    'const query = { select: { eventType: true } };',
  ],
  [
    'a listener that reports its errors to the relay',
    `${CTX}/order-created.listener.ts`,
    `class L { @OnEvent(DOMAIN_EVENTS.USERS_REGISTERED, { ${LISTENER_OPTIONS} }) handle() {} }`,
  ],
  [
    'a transaction in a handler, and the language globals',
    `${CTX}/application/commands/create-order.ts`,
    'class H { execute(): Promise<Map<string, Buffer>> { return this.prisma.transaction(() => Promise.resolve(new Map())); } }',
  ],
  [
    'the guard of an exhaustive switch',
    `${CTX}/application/commands/create-order.ts`,
    'function f(unhandled: never) { throw new Error(`Unhandled outcome: ${String(unhandled)}`); }',
  ],
  [
    'an environment variable in an adapter',
    `${CTX}/infrastructure/carriers/http-carrier.adapter.ts`,
    'export const read = () => process.env;',
  ],
  [
    'a version 7 UUID pipe',
    `${CTX}/orders.controller.ts`,
    "class C { f(@Param('id', new ParseUUIDPipe({ version: '7' })) id: string) {} }",
  ],
  [
    'a regular expression for a name of this system',
    `${CTX}/domain/entities/order.entity.ts`,
    'const ORDER_CODE = /^ord-[a-z]{3}-\\d+$/;',
  ],
  ...[
    '^\\d{6}$',
    '^0\\d+$',
    '^\\d+\\.\\d+$',
    '^\\d{4}-\\d{2}-\\d{4}$',
    '^export-\\d{4}-\\d{2}-\\d{2}$',
  ].map((pattern): [string, string, string] => [
    `the code pattern ${pattern}`,
    `${CTX}/domain/entities/order.entity.ts`,
    `const ORDER_CODE = /${pattern}/;`,
  ]),
  [
    'the TypeScript utility type Exclude',
    `${CTX}/domain/entities/order.entity.ts`,
    "type OpenOrder = Exclude<Order, { status: 'closed' }>;",
  ],
  [
    'the request without the user',
    `${CTX}/orders.controller.ts`,
    'class C { f(@Req() req: FastifyRequest) {} }',
  ],
  [
    'a published port token',
    `${CTX}/orders.module.ts`,
    '@Module({ exports: [ORDER_DIRECTORY_PORT] }) class M {}',
  ],
  [
    'an HTTP call in an infrastructure adapter',
    `${CTX}/infrastructure/carriers/http-carrier.adapter.ts`,
    "export const ping = () => fetch('https://carrier.example');",
  ],
  [
    'a gateway message, which the handshake authenticates',
    'apps/api/src/websocket/orders.gateway.ts',
    "@WebSocketGateway() class G { @SubscribeMessage('ping') ping() {} }",
  ],
  [
    'a cron in a task file',
    'apps/scheduler/src/app/tasks/order-cleanup.task.ts',
    "class S { @Cron('0 3 * * *') purge() {} }",
  ],
  [
    'an interval that each API replica runs',
    'apps/api/src/common/metrics/order.collector.ts',
    'class S { @Interval(1000) collect() {} }',
  ],
  [
    'a dynamic import in the API',
    'apps/api/src/common/swagger/orders.ts',
    "const load = () => import('esm-only');",
  ],
  [
    'a boolean field of a command',
    `${CTX}/set-order-status.ts`,
    'class SetOrderStatusCommand { constructor(readonly enabled: boolean) {} }',
  ],
  [
    'four parameters and three nested blocks',
    `${CTX}/create-order.ts`,
    'function f(a: A, b: B, c: C, d: D) { if (a) { for (const e of b) { if (e) { g(); } } } }',
  ],
  [
    'a long callback in a spec',
    `${CTX}/create-order.spec.ts`,
    `describe('x', () => {\n${'  it();\n'.repeat(60)}});`,
  ],
  ...[
    "vi.mock('node:fs', async (load) => ({ ...(await load()) }));",
    'const orders = harness.module.get<OrderRepositoryPort>(ORDER_REPOSITORY);',
    'const storage = { head: vi.fn() } as unknown as StoragePort;',
    'const started = value as ModuleHarness<PrismaService>;',
    'class RecordingDispatcher implements OrderDispatcherPort {}',
  ].map((code): [string, string, string] => [
    `a spec that keeps the database: ${code}`,
    `${CTX}/orders.integration.spec.ts`,
    code,
  ]),
  [
    'a repository in memory outside a context',
    'libs/infra/src/auth/lib/session-cache.spec.ts',
    'class InMemorySessionRepository implements SessionRepositoryPort {}',
  ],
  [
    'the process streams in the migration CLI',
    'apps/migration/src/main.ts',
    "process.stdout.write('x');",
  ],
  ...['Public()', "Roles('ADMIN')", "RequirePermission('order:read')", 'AnySignedInCaller()'].map(
    (access): [string, string, string] => [
      `a route that declares @${access}`,
      `${CTX}/orders.controller.ts`,
      `@Controller('orders') class C { @Get() @${access} list() {} }`,
    ],
  ),
  [
    'a route of a controller that declares its access',
    'apps/api/src/common/health/orders.controller.ts',
    "@Public() @Controller('orders') class C { @Get() list(@Query() query: ListQuery) {} }",
  ],
  [
    'a log with the fields before the message',
    `${CTX}/create-order.ts`,
    "class C { f(err: Error) { this.logger.error({ err }, 'Order failed'); this.logger.log('Done'); } }",
  ],
];

describe('architecture rules', () => {
  it.each(REJECTED)('reject %s', async (_name, filePath, code, ruleId) => {
    expect(await reportedRules(filePath, code)).toContain(ruleId);
  });

  it.each(ACCEPTED)('accept %s', async (_name, filePath, code) => {
    const rules = await reportedRules(filePath, code);
    expect(rules.filter((ruleId) => ruleId !== UNDEFINED_NAME)).toEqual([]);
  });

  it('accept the globals of the language in a handler', async () => {
    const code =
      'export const read = (signal: AbortSignal): Promise<Map<string, Buffer>> => Promise.resolve(new Map([[String(signal.aborted), Buffer.from(new URL("https://a.example").href)]]));';
    expect(await reportedRules(`${CTX}/application/commands/create-order.ts`, code)).toEqual([]);
  });
});

describe('the workspace ESLint config', () => {
  const workspace = new ESLint({ cwd: WORKSPACE_ROOT });
  const files = new Set([...REJECTED, ...ACCEPTED].map(([, filePath]) => filePath));

  async function configOf(eslint: ESLint, filePath: string): Promise<Linter.Config> {
    const config = (await eslint.calculateConfigForFile(`${WORKSPACE_ROOT}${filePath}`)) as
      Linter.Config | undefined;
    if (!config) throw new Error(`ESLint ignores ${filePath}.`);
    return config;
  }

  beforeAll(() => configOf(workspace, REJECTED[0][1]), CONFIG_LOAD_TIMEOUT_MS);

  it.each([...files])('keeps every architecture rule for %s', async (filePath) => {
    const [actual, expected] = await Promise.all([
      configOf(workspace, filePath),
      configOf(isolated, filePath),
    ]);
    expect(actual.rules).toMatchObject(expected.rules ?? {});
    expect(actual.linterOptions?.noInlineConfig).toBe(true);
  });
});
