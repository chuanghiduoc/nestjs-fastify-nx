import { fileURLToPath } from 'node:url';
import { ESLint, type Linter } from 'eslint';
import tseslint from 'typescript-eslint';
import { architectureRules } from './architecture-rules.mjs';

const WORKSPACE_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const CTX = 'libs/modules/src/orders';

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

const IMPORTS = 'no-restricted-imports';
const SYNTAX = 'no-restricted-syntax';

const REJECTED: [string, string, string, string][] = [
  [
    'Prisma in a domain file',
    `${CTX}/domain/entities/order.entity.ts`,
    "import { PrismaService } from '@nestjs-fastify-nx/infra/database';",
    IMPORTS,
  ],
  [
    'NestJS in a domain file',
    `${CTX}/domain/entities/order.entity.ts`,
    "import { Injectable } from '@nestjs/common';",
    IMPORTS,
  ],
  [
    'the application layer in a domain file',
    `${CTX}/domain/entities/order.entity.ts`,
    "import { x } from '../../application/orders';",
    IMPORTS,
  ],
  [
    'the infrastructure layer in a handler',
    `${CTX}/application/commands/create-order.ts`,
    "import { x } from '../../infrastructure/repositories/prisma-order.repository';",
    IMPORTS,
  ],
  [
    'an HTTP exception in a handler',
    `${CTX}/application/commands/create-order.ts`,
    "import { NotFoundException } from '@nestjs/common';",
    IMPORTS,
  ],
  [
    'an HTTP exception in a flat operation file',
    `${CTX}/create-order.ts`,
    "import { ConflictException } from '@nestjs/common';",
    IMPORTS,
  ],
  [
    'an HTTP exception in libs/core',
    'libs/core/src/lib/errors/order.ts',
    "import { HttpException } from '@nestjs/common';",
    IMPORTS,
  ],
  [
    'a queue in a command handler',
    `${CTX}/application/commands/create-order.ts`,
    "import { InjectQueue } from '@nestjs/bullmq';",
    IMPORTS,
  ],
  [
    'an event emitter in a flat operation file',
    `${CTX}/create-order.ts`,
    "import { EventEmitter2 } from '@nestjs/event-emitter';",
    IMPORTS,
  ],
  [
    'object storage in a listener',
    `${CTX}/application/listeners/order-created.listener.ts`,
    "import { S3Service } from '@nestjs-fastify-nx/infra/storage';",
    IMPORTS,
  ],
  [
    'a mail client in a flat listener',
    `${CTX}/order-created.listener.ts`,
    "import { createTransport } from 'nodemailer';",
    IMPORTS,
  ],
  [
    'an HTTP call in a listener',
    `${CTX}/order-created.listener.ts`,
    "class L { async handle() { await fetch('https://carrier.example'); } }",
    SYNTAX,
  ],
  [
    'a raw client in a listener',
    `${CTX}/order-created.listener.ts`,
    'class L { handle() { return this.prisma.db.order.findMany(); } }',
    SYNTAX,
  ],
  [
    'the in-memory event bus in a handler',
    `${CTX}/application/commands/create-order.ts`,
    "import { EventBus } from '@nestjs/cqrs';",
    IMPORTS,
  ],
  [
    'Swagger in an application DTO',
    `${CTX}/application/dto/order.dto.ts`,
    "import { ApiProperty } from '@nestjs/swagger';",
    IMPORTS,
  ],
  [
    'class-validator in a port',
    `${CTX}/order-repository.port.ts`,
    "import { IsString } from 'class-validator';",
    IMPORTS,
  ],
  [
    'Swagger in an infra adapter',
    'libs/infra/src/redis/lib/redis.ts',
    "import { ApiProperty } from '@nestjs/swagger';",
    IMPORTS,
  ],
  [
    'the database in a controller',
    `${CTX}/presentation/controllers/orders.controller.ts`,
    "import { PrismaService } from '@nestjs-fastify-nx/infra/database';",
    IMPORTS,
  ],
  [
    'a repository in a flat controller',
    `${CTX}/orders.controller.ts`,
    "import { PrismaOrderRepository } from './prisma-order.repository';",
    IMPORTS,
  ],
  [
    'a handler injected in a controller',
    `${CTX}/orders.controller.ts`,
    'class C { constructor(private readonly h: CreateOrderHandler) {} }',
    SYNTAX,
  ],
  [
    'a raw Prisma client in a repository',
    `${CTX}/infrastructure/repositories/prisma-order.repository.ts`,
    'class R { f() { return this.prisma.db.order.findMany(); } }',
    SYNTAX,
  ],
  [
    'a raw Prisma client in a guard',
    'libs/infra/src/auth/lib/order.guard.ts',
    'class G { f() { return this.prisma.db.order.findMany(); } }',
    SYNTAX,
  ],
  [
    'a raw replica client in an app',
    'apps/api/src/orders.ts',
    'function f(prisma: PrismaService) { return prisma.dbRead.order.findMany(); }',
    SYNTAX,
  ],
  [
    'an alias of the raw client',
    'apps/api/src/orders.ts',
    'class C { f() { const client = this.prisma.db; return client.order.findMany(); } }',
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
    'the database in a composition lib',
    'libs/composition/admin/src/orders.service.ts',
    "import { PrismaService } from '@nestjs-fastify-nx/infra/database';",
    IMPORTS,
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
  ['a negative total', `${CTX}/list-orders.ts`, 'const page = { totalCount: -1 };', SYNTAX],
  [
    'a raw client in an app after the general rules',
    'apps/api/src/orders.ts',
    "class C { f(@Param('id') id: string) {} }",
    SYNTAX,
  ],
  [
    'an application layer in a composition lib',
    'libs/composition/admin/src/application/orders.ts',
    'export const x = 1;',
    SYNTAX,
  ],
  [
    'a domain layer in a composition lib',
    'libs/composition/admin/src/domain/orders.ts',
    'export const x = 1;',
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
    'a rule disabled inline',
    `${CTX}/create-order.ts`,
    "// eslint-disable-next-line no-console\nconsole.log('x');",
    'no-console',
  ],
];

const ACCEPTED: [string, string, string][] = [
  [
    'shared packages in a domain file',
    `${CTX}/domain/entities/order.entity.ts`,
    "import { createHash } from 'node:crypto';\nimport { DomainException } from '@nestjs-fastify-nx/core';\nimport { Money } from '../value-objects/money.vo';",
  ],
  [
    'PrismaService in a handler, for its transaction',
    `${CTX}/application/commands/create-order.ts`,
    "import { PrismaService } from '@nestjs-fastify-nx/infra/database';",
  ],
  [
    'a queue in a listener',
    `${CTX}/application/listeners/order.listener.ts`,
    "import { InjectQueue } from '@nestjs/bullmq';\nimport { OnEvent } from '@nestjs/event-emitter';",
  ],
  [
    'a queue in a dispatcher',
    `${CTX}/infrastructure/dispatchers/bullmq-order.dispatcher.ts`,
    "import { InjectQueue } from '@nestjs/bullmq';",
  ],
  [
    'decorators in a flat DTO',
    `${CTX}/orders.dto.ts`,
    "import { ApiProperty } from '@nestjs/swagger';\nimport { IsString } from 'class-validator';",
  ],
  [
    'an HTTP exception in a presentation adapter',
    `${CTX}/presentation/multipart/read.ts`,
    "import { BadRequestException } from '@nestjs/common';",
  ],
  [
    'a version 7 UUID pipe',
    `${CTX}/orders.controller.ts`,
    "class C { f(@Param('id', new ParseUUIDPipe({ version: '7' })) id: string) {} }",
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
    'a raw client in a spec',
    `${CTX}/prisma-order.repository.integration.spec.ts`,
    'await prisma.db.order.findMany();',
  ],
  [
    'the raw client in the folder that owns it',
    'libs/infra/src/database/lib/orders.ts',
    'class R { f() { return this.prisma.dbRead.order.findMany(); } }',
  ],
  [
    'the raw client handed to a library that opens its own transactions',
    'libs/infra/src/auth/lib/auth.module.ts',
    'const auth = createAuth(prisma.db, mail);',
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
  ['the console in the migration CLI', 'apps/migration/src/main.ts', "console.log('x');"],
];

describe('architecture rules', () => {
  it.each(REJECTED)('reject %s', async (_name, filePath, code, ruleId) => {
    expect(await reportedRules(filePath, code)).toContain(ruleId);
  });

  it.each(ACCEPTED)('accept %s', async (_name, filePath, code) => {
    expect(await reportedRules(filePath, code)).toEqual([]);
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

  it.each([...files])('keeps every architecture rule for %s', async (filePath) => {
    const [actual, expected] = await Promise.all([
      configOf(workspace, filePath),
      configOf(isolated, filePath),
    ]);
    expect(actual.rules).toMatchObject(expected.rules ?? {});
    expect(actual.linterOptions?.noInlineConfig).toBe(true);
  });
});
