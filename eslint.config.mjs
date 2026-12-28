// @ts-check
import nxPlugin from '@nx/eslint-plugin';
import tseslint from 'typescript-eslint';
import { defineConfig } from 'eslint/config';
import { architectureRules } from './tools/generators/src/eslint-rules/architecture-rules.mjs';
import { fileKindRules } from './tools/generators/src/eslint-rules/file-kinds.mjs';
import noCrossContextImports from './tools/generators/src/eslint-rules/no-cross-context-imports.mjs';
import noRequestUser from './tools/generators/src/eslint-rules/no-request-user.mjs';
import outboxPublishInTransaction from './tools/generators/src/eslint-rules/outbox-publish-in-transaction.mjs';
import prismaClientAccess from './tools/generators/src/eslint-rules/prisma-client-access.mjs';
import prismaTableOwnership from './tools/generators/src/eslint-rules/prisma-table-ownership.mjs';
import { PROJECT } from './tools/generators/src/eslint-rules/project.map.mjs';

const libsGroupsPlugin = {
  rules: {
    'no-cross-context-imports': noCrossContextImports,
    'no-request-user': noRequestUser,
    'outbox-publish-in-transaction': outboxPublishInTransaction,
    'prisma-client-access': prismaClientAccess,
    'prisma-table-ownership': prismaTableOwnership,
  },
};

// @nx/eslint-plugin ships tseslint-flavoured flat configs; defineConfig's stricter
// ConfigWithExtends doesn't accept them nominally, so widen once at the boundary.
const nxConfigs = /** @type {import('eslint').Linter.Config[]} */ ([
  ...nxPlugin.configs['flat/base'],
  ...nxPlugin.configs['flat/typescript'],
]);

export default defineConfig(
  ...nxConfigs,

  // Global ignores
  {
    ignores: [
      '**/dist/**',
      '**/out-tsc/**',
      '**/node_modules/**',
      '**/.nx/**',
      '**/coverage/**',
      '**/tmp/**',
      // Tool-generated sources (Orval REST client, etc.) are owned by the
      // generator, not the developer — regenerated on every codegen run and
      // never hand-edited. Linting them only surfaces the generator's stylistic
      // choices (e.g. orval 8.15's escaped `\/` in string literals), which we
      // cannot fix without forking the tool.
      '**/generated/**',
      'prisma/migrations/**',
      '**/*.js',
      '**/*.mjs',
      '**/*.cjs',
    ],
  },

  // TypeScript files — production boundaries
  {
    files: ['**/*.ts'],
    ignores: ['**/*.spec.ts', '**/e2e/**/*.ts'],
    extends: [
      // Correctness-focused, not strictTypeChecked: the latter's stylistic rules
      // (no-extraneous-class on every @Module(), dot-notation vs our process.env['X'])
      // fight this stack. High-value strict rules are re-enabled individually below.
      ...tseslint.configs.recommendedTypeChecked,
    ],
    languageOptions: {
      parserOptions: {
        // Let TypeScript resolve the nearest referenced project for each file.
        // Pointing every Nx lint task at tsconfig.base.json created a separate
        // workspace-wide Program per process and also pulled cache/build output
        // into typed linting.
        // Root tooling configs are covered by tsconfig.tools.json, which nothing referenced: the
        // root tsconfig declares `files: []`, so linting one failed with "was not found by the
        // project service" — and since lint-staged runs on staged files, that made any commit
        // touching prisma.config.ts or vitest.setup.ts impossible.
        projectService: {
          allowDefaultProject: [
            'prisma.config.ts',
            'orval.config.ts',
            'vitest.setup.ts',
            'vitest.shared.ts',
          ],
          defaultProject: 'tsconfig.tools.json',
        },
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      // A type-only interface imported as a value leaks into swc's design:paramtypes.
      '@typescript-eslint/consistent-type-imports': [
        'error',
        { prefer: 'type-imports', fixStyle: 'separate-type-imports' },
      ],
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          caughtErrorsIgnorePattern: '^_',
          ignoreRestSiblings: true,
        },
      ],
      '@typescript-eslint/no-non-null-assertion': 'error',
      '@typescript-eslint/switch-exhaustiveness-check': 'error',
      '@typescript-eslint/no-unnecessary-type-assertion': 'error',
      '@typescript-eslint/no-unnecessary-boolean-literal-compare': 'error',
      '@typescript-eslint/prefer-nullish-coalescing': [
        'error',
        { ignorePrimitives: { string: true, boolean: true } },
      ],
      '@typescript-eslint/restrict-template-expressions': [
        'error',
        { allowNumber: true, allowBoolean: true },
      ],
      eqeqeq: ['error', 'smart'],
      // Only ever fires on numeric HttpStatus comparisons here (no string enums), where comparing a
      // status number to an HttpStatus member is safe and idiomatic — pure noise, off.
      '@typescript-eslint/no-unsafe-enum-comparison': 'off',
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/prefer-readonly': 'error',
      // Deprecated API usage is tech debt with a known migration path — fail the build so it
      // never silently accumulates. Type-aware: reads @deprecated JSDoc from our own symbols and
      // library .d.ts alike (Zod, NestJS, Prisma, …). Relies on parserOptions.project above.
      '@typescript-eslint/no-deprecated': 'error',
      // Unhandled promises are silent data-loss/ordering bugs in an async, event-driven
      // service. Type-aware — relies on the parserOptions.project set above.
      '@typescript-eslint/no-floating-promises': 'error',
      '@nx/enforce-module-boundaries': [
        'error',
        {
          enforceBuildableLibDependency: true,
          allow: ['#prisma/contract', '#prisma/contract.json'],
          depConstraints: [
            {
              sourceTag: 'scope:api',
              onlyDependOnLibsWithTags: [
                'scope:modules',
                'scope:composition',
                'scope:core',
                'scope:shared',
                'scope:contracts',
                'scope:infra',
              ],
            },
            {
              sourceTag: 'scope:worker',
              onlyDependOnLibsWithTags: [
                'scope:modules',
                'scope:core',
                'scope:shared',
                'scope:contracts',
                'scope:infra',
              ],
            },
            {
              sourceTag: 'scope:scheduler',
              onlyDependOnLibsWithTags: [
                'scope:modules',
                'scope:core',
                'scope:shared',
                'scope:contracts',
                'scope:infra',
              ],
            },
            {
              // The migration app is a thin CMD wrapper around `prisma db
              // migrate` and `prisma/seed.mjs`. It must NOT pull in domain code
              // — accidentally importing a use-case here would couple schema
              // rollouts to runtime business logic. Empty allow-list enforces
              // that.
              sourceTag: 'scope:migration',
              onlyDependOnLibsWithTags: [],
            },
            {
              sourceTag: 'scope:modules',
              onlyDependOnLibsWithTags: [
                'scope:core',
                'scope:shared',
                'scope:contracts',
                'scope:infra',
              ],
            },
            {
              // Composition modules cross-cut multiple bounded contexts to expose
              // grouped surfaces (admin, BFF, ...). Feature modules MUST NOT
              // depend on these — flow is one-way downward: composition → modules.
              sourceTag: 'scope:composition',
              onlyDependOnLibsWithTags: [
                'scope:modules',
                'scope:composition',
                'scope:core',
                'scope:shared',
                'scope:contracts',
                'scope:infra',
              ],
            },
            {
              sourceTag: 'scope:infra',
              onlyDependOnLibsWithTags: [
                'scope:core',
                'scope:shared',
                'scope:contracts',
                'scope:infra',
              ],
            },
            {
              sourceTag: 'scope:core',
              onlyDependOnLibsWithTags: ['scope:shared'],
            },
            {
              sourceTag: 'scope:contracts',
              onlyDependOnLibsWithTags: ['scope:shared'],
            },
            {
              sourceTag: 'scope:shared',
              onlyDependOnLibsWithTags: [],
            },
            {
              sourceTag: 'scope:client',
              onlyDependOnLibsWithTags: ['scope:shared', 'scope:contracts'],
            },
            {
              sourceTag: 'scope:tools',
              onlyDependOnLibsWithTags: [],
            },
            {
              sourceTag: 'scope:testing',
              onlyDependOnLibsWithTags: [
                'scope:core',
                'scope:shared',
                'scope:contracts',
                'scope:infra',
                'scope:modules',
              ],
            },
          ],
        },
      ],
    },
  },

  // Test files — relaxed: allow scope:testing imports
  {
    files: ['**/*.spec.ts', '**/e2e/**/*.ts'],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      // Core hygiene applies to tests too, but not the type-aware preset — mocks legitimately
      // lean on `any`/non-null assertions that would otherwise drown tests in noise.
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          caughtErrorsIgnorePattern: '^_',
          ignoreRestSiblings: true,
        },
      ],
      '@typescript-eslint/consistent-type-imports': [
        'error',
        { prefer: 'type-imports', fixStyle: 'separate-type-imports' },
      ],
      '@nx/enforce-module-boundaries': [
        'error',
        {
          enforceBuildableLibDependency: true,
          allow: [],
          depConstraints: [
            {
              sourceTag: '*',
              onlyDependOnLibsWithTags: ['*'],
            },
          ],
        },
      ],
    },
  },

  // Root tooling configs sit outside every Nx project. lint-staged passes absolute paths, which the
  // project service cannot map to `allowDefaultProject`, so these files lint untyped.
  {
    files: ['vitest.shared.ts', 'vitest.setup.ts', 'prisma.config.ts', 'orval.config.ts'],
    ...tseslint.configs.disableTypeChecked,
    languageOptions: {
      parserOptions: {
        projectService: false,
        project: false,
      },
    },
  },

  // Context boundaries inside the libs/modules group: no cross-context imports, no deep imports
  // past a context barrel, and the group root stays group-internal. Nx tags no longer see
  // contexts once they are folders, so this rule owns that edge.
  {
    files: ['**/*.ts'],
    ignores: ['**/*.spec.ts', '**/*.test.ts', '**/e2e/**'],
    plugins: {
      'libs-groups': libsGroupsPlugin,
    },
    rules: {
      'libs-groups/no-cross-context-imports': 'error',
      'libs-groups/no-request-user': 'error',
    },
  },

  {
    basePath: import.meta.dirname,
    files: ['libs/modules/src/**/*.ts', 'libs/infra/src/**/*.ts', 'apps/*/src/**/*.ts'],
    ignores: ['**/*.spec.ts', '**/*.test.ts', '**/e2e/**'],
    plugins: {
      'libs-groups': libsGroupsPlugin,
    },
    rules: {
      'libs-groups/outbox-publish-in-transaction': 'error',
      'libs-groups/prisma-client-access': 'error',
      'libs-groups/prisma-table-ownership': 'error',
    },
  },

  ...architectureRules,
  ...fileKindRules(PROJECT),
);
