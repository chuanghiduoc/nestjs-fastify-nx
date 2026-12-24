/// <reference types="vitest/globals" />
import { createTreeWithEmptyWorkspace } from '@nx/devkit/testing';
import { getProjects, readJson, readProjectConfiguration } from '@nx/devkit';
import type { Tree } from '@nx/devkit';
import * as ts from 'typescript';
import { moduleGenerator } from './generator';
import { PERMISSION_CATALOG, PERMISSION_CATALOG_INDEX } from './register-permissions';

const GROUP_PACKAGE = 'libs/modules/package.json';

interface ParsedSourceFile extends ts.SourceFile {
  readonly parseDiagnostics: readonly ts.Diagnostic[];
}

function listTypeScriptFiles(tree: Tree, dir: string): string[] {
  return tree.children(dir).flatMap((entry) => {
    const entryPath = `${dir}/${entry}`;
    if (!tree.isFile(entryPath)) {
      return listTypeScriptFiles(tree, entryPath);
    }
    return entryPath.endsWith('.ts') ? [entryPath] : [];
  });
}

function parseTypeScriptFile(tree: Tree, file: string): ParsedSourceFile {
  const source = tree.read(file, 'utf-8') ?? '';
  return ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  ) as ParsedSourceFile;
}

function seedPermissionCatalog(tree: Tree): void {
  tree.write(
    PERMISSION_CATALOG_INDEX,
    "export { FILE } from './file';\nexport { ORDER } from './order';\n",
  );
  tree.write(`${PERMISSION_CATALOG}/order.ts`, 'export const ORDER = {};\n');
}

function seedGroupPackage(tree: Tree): void {
  tree.write(
    GROUP_PACKAGE,
    JSON.stringify(
      {
        name: '@nestjs-fastify-nx/modules',
        version: '0.0.1',
        private: true,
        exports: {
          '.': { types: './src/index.ts', default: './src/index.ts' },
        },
      },
      null,
      2,
    ),
  );
}

describe('module generator', () => {
  let tree: Tree;

  beforeEach(() => {
    tree = createTreeWithEmptyWorkspace();
    if (tree.exists('.oxfmtrc.json')) {
      tree.delete('.oxfmtrc.json');
    }
    if (!tree.exists('.prettierrc')) {
      tree.write(
        '.prettierrc',
        JSON.stringify({
          singleQuote: true,
          trailingComma: 'all',
          printWidth: 100,
          tabWidth: 2,
          semi: true,
          arrowParens: 'always',
          endOfLine: 'lf',
        }),
      );
    }
    if (!tree.exists('tsconfig.base.json')) {
      tree.write('tsconfig.base.json', JSON.stringify({ compilerOptions: { composite: true } }));
    }
    seedGroupPackage(tree);
    seedPermissionCatalog(tree);
  });

  describe('folder modules (directory=modules)', () => {
    it('scaffolds a flat folder under libs/modules/src and registers no project', async () => {
      await moduleGenerator(tree, { name: 'orders', directory: 'modules' });

      expect(tree.exists('libs/modules/src/orders/orders.module.ts')).toBe(true);
      expect([...getProjects(tree).keys()]).not.toContain('modules-orders');
      expect(() => readProjectConfiguration(tree, 'modules-orders')).toThrow();
    });

    it('emits the leaf file set with colocated operations and adapter', async () => {
      await moduleGenerator(tree, { name: 'orders', directory: 'modules' });
      const folder = 'libs/modules/src/orders';

      for (const file of [
        'orders.module.ts',
        'index.ts',
        'orders.controller.ts',
        'orders.dto.ts',
        'create-orders.ts',
        'list-orders.ts',
        'orders-repository.port.ts',
        'prisma-orders.repository.ts',
        'orders.integration.spec.ts',
      ]) {
        expect(tree.exists(`${folder}/${file}`), file).toBe(true);
      }
      expect(tree.exists(`${folder}/orders.controller.spec.ts`)).toBe(false);
    });

    it('generates parsable TypeScript for kebab-case names', async () => {
      await moduleGenerator(tree, { name: 'order-items', directory: 'modules' });
      const folder = 'libs/modules/src/order-items';

      const create = tree.read(`${folder}/create-order-items.ts`, 'utf-8') ?? '';
      expect(create).toContain('private readonly orderItems:');
      expect(create).toContain('this.orderItems.create(');
      expect(create).not.toContain('order-items.');

      const repository = tree.read(`${folder}/prisma-order-items.repository.ts`, 'utf-8') ?? '';
      expect(repository).toContain('.orderItems.create(');
      expect(repository).toContain('.orderItems.findFirst(');
      expect(repository).toContain('.orderItems.findMany(');
      expect(repository).not.toContain('order-items.');

      const generated = listTypeScriptFiles(tree, folder);
      expect(generated.length).toBeGreaterThan(0);
      for (const file of generated) {
        expect(parseTypeScriptFile(tree, file).parseDiagnostics, file).toEqual([]);
      }
    });

    it('emits no project files: no package.json, project.json, tsconfig or vitest config', async () => {
      await moduleGenerator(tree, { name: 'orders', directory: 'modules' });

      expect(tree.exists('libs/modules/orders')).toBe(false);
      for (const file of [
        'package.json',
        'project.json',
        'tsconfig.json',
        'tsconfig.lib.json',
        'tsconfig.spec.json',
        'vitest.config.mts',
      ]) {
        expect(tree.exists(`libs/modules/src/orders/${file}`), file).toBe(false);
      }
    });

    it('adds the exports-map entry to the group package.json and keeps entries sorted', async () => {
      seedGroupPackageModified(tree);
      await moduleGenerator(tree, { name: 'orders', directory: 'modules' });

      const pkg = readJson(tree, GROUP_PACKAGE);
      expect(pkg.exports['./orders']).toEqual({
        types: './src/orders/index.ts',
        default: './src/orders/index.ts',
      });
      expect(pkg.exports['./users']).toEqual({
        types: './src/users/index.ts',
        default: './src/users/index.ts',
      });
      expect(pkg.exports['.']).toEqual({ types: './src/index.ts', default: './src/index.ts' });
      expect(Object.keys(pkg.exports)).toEqual([...Object.keys(pkg.exports)].sort());
    });

    it('colocates the command with its handler in one operation file', async () => {
      await moduleGenerator(tree, { name: 'orders', directory: 'modules' });

      const create = tree.read('libs/modules/src/orders/create-orders.ts', 'utf-8') ?? '';
      expect(create).toContain(
        "import { Command, CommandHandler, type ICommandHandler } from '@nestjs/cqrs'",
      );
      expect(create).toContain('export class CreateOrdersCommand extends Command<OrdersDto>');
      expect(create).toContain('@CommandHandler(CreateOrdersCommand)');
      expect(create).toMatch(/implements ICommandHandler<\s*CreateOrdersCommand,\s*OrdersDto\s*>/);
      expect(create).not.toContain('@Injectable()');
    });

    it('colocates the query with its handler in one operation file', async () => {
      await moduleGenerator(tree, { name: 'orders', directory: 'modules' });

      const list = tree.read('libs/modules/src/orders/list-orders.ts', 'utf-8') ?? '';
      expect(list).toContain(
        "import { Query, QueryHandler, type IQueryHandler } from '@nestjs/cqrs'",
      );
      expect(list).toContain('export class ListOrdersQuery extends Query<ListOrdersResult>');
      expect(list).toContain('@QueryHandler(ListOrdersQuery)');
      expect(list).toMatch(/implements IQueryHandler<\s*ListOrdersQuery,\s*ListOrdersResult\s*>/);
    });

    it('registers the repository provider and both handlers in the module', async () => {
      await moduleGenerator(tree, { name: 'orders', directory: 'modules' });

      const moduleFile = tree.read('libs/modules/src/orders/orders.module.ts', 'utf-8') ?? '';
      expect(moduleFile).toContain('ORDERS_REPOSITORY, useClass: PrismaOrdersRepository');
      expect(moduleFile).toContain('ListOrdersHandler');
      expect(moduleFile).toContain('CreateOrdersHandler');
    });

    it('exports commands and queries from the barrel, never handlers', async () => {
      await moduleGenerator(tree, { name: 'orders', directory: 'modules' });

      const barrel = tree.read('libs/modules/src/orders/index.ts', 'utf-8') ?? '';
      expect(barrel).toContain('CreateOrdersCommand');
      expect(barrel).toContain('ListOrdersQuery');
      expect(barrel).not.toContain('CreateOrdersHandler');
      expect(barrel).not.toContain('ListOrdersHandler');
    });

    it('controller dispatches through the buses and validates the id param declaratively', async () => {
      await moduleGenerator(tree, { name: 'orders', directory: 'modules' });

      const controller = tree.read('libs/modules/src/orders/orders.controller.ts', 'utf-8') ?? '';
      expect(controller).toContain('@CurrentUser()');
      expect(controller).toContain('requireOrganizationId(');
      expect(controller).toContain('new CreateOrdersCommand');
      expect(controller).toContain('new ListOrdersQuery');
      expect(controller).toContain('@ApiPaginatedResponse');
      expect(controller).not.toContain('ApiOkResponse');
    });

    it('repository adapter targets the prisma delegate with tenant scoping and keyset pagination', async () => {
      await moduleGenerator(tree, { name: 'orders', directory: 'modules' });

      const repo = tree.read('libs/modules/src/orders/prisma-orders.repository.ts', 'utf-8') ?? '';
      expect(repo).toContain('implements OrdersRepositoryPort');
      expect(repo).toMatch(/runTenantScoped\(\s*\(client\) => client\.orders\.create/);
      expect(repo).toMatch(/runTenantScoped\(\s*\(client\) => client\.orders\.findFirst/);
      expect(repo).toMatch(/runTenantScoped\(\s*\(client\) =>\s*client\.orders\.findMany/);
      expect(repo).not.toMatch(/writeTarget\(\)|readTarget\(\)/);
      expect(repo).toContain('organizationId');
      expect(repo).toContain('keysetAfter');
      expect(repo).toContain('takePage');
    });

    it('tests the context through its commands and queries', async () => {
      await moduleGenerator(tree, { name: 'orders', directory: 'modules' });

      const spec = tree.read('libs/modules/src/orders/orders.integration.spec.ts', 'utf-8') ?? '';
      expect(spec).toContain('imports: [OrdersModule]');
      expect(spec).toContain('new CreateOrdersCommand(');
      expect(spec).toContain('new ListOrdersQuery(');
      expect(spec).not.toContain('Repository');
      expect(spec.match(/harness\.(execute|query)\(/g)).toHaveLength(2);
      expect(spec.match(/harness\.inOrganization\(/g)).toHaveLength(2);
    });

    it('presentation dto is the only template file importing @nestjs/swagger', async () => {
      await moduleGenerator(tree, { name: 'orders', directory: 'modules' });

      for (const file of [
        'orders.module.ts',
        'index.ts',
        'create-orders.ts',
        'list-orders.ts',
        'orders-repository.port.ts',
        'prisma-orders.repository.ts',
      ]) {
        const content = tree.read(`libs/modules/src/orders/${file}`, 'utf-8') ?? '';
        expect(content, `${file} must not import @nestjs/swagger`).not.toContain('@nestjs/swagger');
      }
      const dto = tree.read('libs/modules/src/orders/orders.dto.ts', 'utf-8') ?? '';
      expect(dto).toContain('@nestjs/swagger');
    });

    it('emitted files contain zero TODO or FIXME', async () => {
      await moduleGenerator(tree, { name: 'orders', directory: 'modules' });

      const filesToCheck = [
        'orders.module.ts',
        'index.ts',
        'orders.controller.ts',
        'orders.dto.ts',
        'create-orders.ts',
        'list-orders.ts',
        'prisma-orders.repository.ts',
        'orders.integration.spec.ts',
      ];
      for (const file of filesToCheck) {
        const content = tree.read(`libs/modules/src/orders/${file}`, 'utf-8') ?? '';
        expect(content, `${file} contains TODO`).not.toMatch(/\bTODO\b/);
        expect(content, `${file} contains FIXME`).not.toMatch(/\bFIXME\b/);
      }
    });

    it('declares the permissions of the module in a file of its own', async () => {
      await moduleGenerator(tree, { name: 'order-items', directory: 'modules' });

      const definition = `${PERMISSION_CATALOG}/order-items.ts`;
      const source = tree.read(definition, 'utf-8') ?? '';
      expect(source).toContain('export const ORDER_ITEMS = defineResource({');
      expect(source).toContain("type: 'order_items'");
      expect(source).toContain("actions: ['read', 'create']");
      expect(source).toContain("scope: 'organization'");
      expect(source).toContain('roles: {}');
      expect(parseTypeScriptFile(tree, definition).parseDiagnostics).toEqual([]);
    });

    it('adds one sorted line to the catalog index', async () => {
      await moduleGenerator(tree, { name: 'invoices', directory: 'modules' });

      expect(tree.read(PERMISSION_CATALOG_INDEX, 'utf-8')).toBe(
        [
          "export { FILE } from './file';",
          "export { INVOICES } from './invoices';",
          "export { ORDER } from './order';",
          '',
        ].join('\n'),
      );
    });

    it('guards every generated route with the scaffolded permission', async () => {
      await moduleGenerator(tree, { name: 'invoices', directory: 'modules' });

      const controller =
        tree.read('libs/modules/src/invoices/invoices.controller.ts', 'utf-8') ?? '';
      expect(controller).toContain("from '@nestjs-fastify-nx/infra/authorization'");
      expect(controller).toContain('@RequirePermission(PERMISSIONS.INVOICES_CREATE)');
      expect(controller).toContain('@RequirePermission(PERMISSIONS.INVOICES_READ)');
      expect(controller.match(/@RequirePermission\(/g)).toHaveLength(2);
    });

    it('changes nothing when the catalog already holds the resource', async () => {
      const indexBefore = tree.read(PERMISSION_CATALOG_INDEX, 'utf-8');

      await expect(moduleGenerator(tree, { name: 'order', directory: 'modules' })).rejects.toThrow(
        /already exists/,
      );

      expect(tree.read(PERMISSION_CATALOG_INDEX, 'utf-8')).toBe(indexBefore);
      expect(tree.exists('libs/modules/src/order')).toBe(false);
    });

    it('writes no module files when the permission catalog is missing', async () => {
      tree.delete(PERMISSION_CATALOG_INDEX);

      await expect(
        moduleGenerator(tree, { name: 'invoices', directory: 'modules' }),
      ).rejects.toThrow(/does not exist/);

      expect(tree.exists('libs/modules/src/invoices')).toBe(false);
    });

    it('refuses to scaffold over an existing folder', async () => {
      tree.write('libs/modules/src/orders/orders.module.ts', 'export {}');

      await expect(moduleGenerator(tree, { name: 'orders', directory: 'modules' })).rejects.toThrow(
        /already exists/,
      );
    });
  });

  describe('composition modules (directory=composition, unchanged orchestrator scaffold)', () => {
    it('places module under libs/composition with correct project name and scope tag', async () => {
      await moduleGenerator(tree, { name: 'admin', directory: 'composition' });

      const config = readProjectConfiguration(tree, 'composition-admin');
      expect(config.root).toBe('libs/composition/admin');
      expect(config.tags).toEqual(['scope:composition']);
      expect(tree.exists('libs/composition/admin/src/admin.module.ts')).toBe(true);
    });

    it('composition module workspace package uses composition- prefix', async () => {
      await moduleGenerator(tree, { name: 'billing', directory: 'composition' });

      const packageJson = readJson(tree, 'libs/composition/billing/package.json');
      expect(packageJson.name).toBe('@nestjs-fastify-nx/composition-billing');
    });

    it('emits project files (package.json, tsconfig, vitest config) for composition', async () => {
      await moduleGenerator(tree, { name: 'billing', directory: 'composition' });

      for (const file of [
        'package.json',
        'tsconfig.json',
        'tsconfig.lib.json',
        'tsconfig.spec.json',
        'vitest.config.mts',
      ]) {
        expect(tree.exists(`libs/composition/billing/${file}`), file).toBe(true);
      }
    });

    it('never generates domain/application/infrastructure/testing layers for composition', async () => {
      await moduleGenerator(tree, { name: 'billing', directory: 'composition' });

      for (const layer of ['domain', 'application', 'infrastructure', 'testing']) {
        expect(tree.exists(`libs/composition/billing/src/${layer}`), layer).toBe(false);
      }
      expect(tree.exists('libs/composition/billing/src/billing-listeners.module.ts')).toBe(false);
    });

    it('guards the generated route with a permission of its own', async () => {
      await moduleGenerator(tree, { name: 'billing', directory: 'composition' });

      const controller =
        tree.read(
          'libs/composition/billing/src/presentation/controllers/billing.controller.ts',
          'utf-8',
        ) ?? '';
      expect(controller).toContain('@RequirePermission(PERMISSIONS.BILLING_READ)');
      const definition = tree.read(`${PERMISSION_CATALOG}/billing.ts`, 'utf-8') ?? '';
      expect(definition).toContain("type: 'billing'");
      expect(definition).toContain("actions: ['read']");
    });

    it('leaves the group package.json untouched', async () => {
      await moduleGenerator(tree, { name: 'admin', directory: 'composition' });

      const pkg = readJson(tree, GROUP_PACKAGE);
      expect(Object.keys(pkg.exports)).toEqual(['.']);
    });

    it('names the vitest project after the resolved project name', async () => {
      await moduleGenerator(tree, { name: 'billing', directory: 'composition' });

      const vitestConfig = tree.read('libs/composition/billing/vitest.config.mts', 'utf-8') ?? '';
      expect(vitestConfig).toContain("name: 'composition-billing'");
    });
  });

  describe('directory normalization — backward compat full paths', () => {
    it('accepts "libs/modules" as equivalent to "modules"', async () => {
      await moduleGenerator(tree, { name: 'payments', directory: 'libs/modules' });

      expect(tree.exists('libs/modules/src/payments/payments.module.ts')).toBe(true);
    });

    it('accepts "libs/composition" as equivalent to "composition"', async () => {
      await moduleGenerator(tree, {
        name: 'reports',
        directory: 'libs/composition',
      });

      const config = readProjectConfiguration(tree, 'composition-reports');
      expect(config.root).toBe('libs/composition/reports');
      expect(config.tags).toContain('scope:composition');
    });

    it('throws for an unrecognized directory value', async () => {
      await expect(moduleGenerator(tree, { name: 'bad', directory: 'libs/other' })).rejects.toThrow(
        /Invalid --directory/,
      );
    });
  });
});

function seedGroupPackageModified(tree: Tree): void {
  tree.write(
    GROUP_PACKAGE,
    JSON.stringify(
      {
        name: '@nestjs-fastify-nx/modules',
        version: '0.0.1',
        private: true,
        exports: {
          '.': { types: './src/index.ts', default: './src/index.ts' },
          './users': { types: './src/users/index.ts', default: './src/users/index.ts' },
        },
      },
      null,
      2,
    ),
  );
}
