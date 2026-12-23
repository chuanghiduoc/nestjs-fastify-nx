import { resolve } from 'node:path';
import boundaries from 'eslint-plugin-boundaries';
import { fileKindsOf } from './file-kinds.map.mjs';

const WORKSPACE_ROOT = resolve(import.meta.dirname, '../../../..');
const SOURCE_FILES = [
  'libs/{modules,core,shared,contracts,infra,composition}/**/*.ts',
  'apps/*/src/**/*.ts',
];
const TEST_FILES = [
  '**/*.spec.ts',
  '**/*.test.ts',
  '**/e2e/**',
  '**/testing/**',
  '**/index.testing.ts',
];
const OUTPUT_FILES = ['**/generated/**', '**/out-tsc/**', '**/*.d.ts'];
const WILDCARD = /[*{]/;
const ANY_ORIGIN = { module: { origin: ['local', 'external', 'core'] } };
const MAP = 'tools/generators/src/eslint-rules/file-kinds.map.mjs';

const PACKAGE_NAME =
  /^(?:@[a-z0-9._-]+\/\*|(?:node:|@[a-z0-9._-]+\/)?[a-z0-9][a-z0-9._-]*(?:\/[a-z0-9._-]+)*(?:\/\*)?)$/i;
const FOLDER_NAME = /^[a-z0-9][a-z0-9._-]*(?:\/[a-z0-9._-]+)*(?:\/\*)?$/;

const knownFile = {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      unknownFile: [
        'No file kind matches this path, so no rule can check this file.',
        'Move the code to a kind that exists, for example an operation, a port, or an adapter with the name <name>.adapter.ts.',
        `The kinds are in ${MAP}. If the project needs a new folder, declare it in project.map.mjs.`,
      ].join(' '),
    },
  },
  create: (context) => ({
    Program: (node) => context.report({ node, messageId: 'unknownFile' }),
  }),
};

function assertNamed(names, pattern) {
  const open = names.filter((name) => !pattern.test(name));
  if (open.length === 0) return;
  throw new Error(`project.map.mjs must name each entry. Replace: ${open.join(', ')}`);
}

function assertProjectIsClosed(project) {
  const { contextVendors, infraFolders, packages } = project;
  assertNamed([contextVendors, infraFolders, packages].flatMap(Object.values).flat(), PACKAGE_NAME);
  const { apiFolders, coreFolders, sharedFiles, workerApps, adapterRoles } = project;
  assertNamed(
    [
      ...Object.keys(infraFolders),
      ...apiFolders,
      ...coreFolders,
      ...sharedFiles,
      ...workerApps,
      ...adapterRoles,
    ],
    FOLDER_NAME,
  );
}

function moduleOf(name) {
  const segments = name.split('/');
  const size = name.startsWith('@') ? 2 : 1;
  const source = segments.slice(0, size).join('/');
  const internalPath = segments.slice(size).join('/');
  return internalPath ? { source, internalPath } : { source };
}

function allowNamesOnly({ kind }, [name, allowed]) {
  return {
    from: { file: { categories: kind } },
    disallow: {
      to: { module: moduleOf(name) },
      dependency: { specifiers: `!(${allowed.join('|')})` },
    },
    message: `A file of kind "${kind}" uses only these names of ${name}: ${allowed.join(', ')}.`,
  };
}

function policiesOf(fileKind) {
  const { kind, scope, local, packages, hint, names = {}, vendors = {} } = fileKind;
  const from = { file: { categories: kind } };
  const sameContext =
    scope === 'context' ? { captured: { context: '{{ from.file.captured.context }}' } } : {};
  const allowed = [
    ...local.map((target) => ({ to: { file: { categories: target, ...sameContext } } })),
    ...packages.map((name) => ({ to: { module: moduleOf(name) } })),
  ];
  return [
    {
      from,
      disallow: { to: ANY_ORIGIN },
      message: `A file of kind "${kind}" cannot import this. ${hint}`,
    },
    ...(allowed.length > 0 ? [{ from, allow: allowed }] : []),
    ...Object.entries(vendors).map(([owner, sources]) => ({
      from: { file: { categories: kind, captured: { [scope]: owner } } },
      allow: sources.map((name) => ({ to: { module: moduleOf(name) } })),
    })),
    ...Object.entries(names).map((entry) => allowNamesOnly(fileKind, entry)),
  ];
}

function descriptorsOf({ kind, scope, files }) {
  return files.map((pattern) => ({
    pattern,
    category: kind,
    exclusive: true,
    ...(scope && WILDCARD.test(pattern) ? { capture: [scope] } : {}),
  }));
}

export function fileKindRules(project) {
  assertProjectIsClosed(project);
  const fileKinds = fileKindsOf(project);
  return [
    {
      name: 'architecture/file-kinds',
      basePath: WORKSPACE_ROOT,
      files: SOURCE_FILES,
      ignores: [...TEST_FILES, ...OUTPUT_FILES],
      plugins: { boundaries },
      settings: {
        'boundaries/root-path': WORKSPACE_ROOT,
        'boundaries/legacy-templates': false,
        'boundaries/flag-as-external': { customSourcePatterns: ['@nestjs-fastify-nx/**'] },
        'boundaries/files': fileKinds.flatMap(descriptorsOf),
        'import/resolver': { node: { extensions: ['.ts'] } },
      },
      rules: {
        'boundaries/dependencies': [
          'error',
          {
            default: 'disallow',
            checkAllOrigins: true,
            policies: fileKinds.flatMap(policiesOf),
          },
        ],
      },
    },
    {
      name: 'architecture/unknown-file',
      basePath: WORKSPACE_ROOT,
      files: SOURCE_FILES,
      ignores: [...TEST_FILES, ...OUTPUT_FILES, ...fileKinds.flatMap(({ files }) => files)],
      plugins: { architecture: { rules: { 'known-file': knownFile } } },
      rules: { 'architecture/known-file': 'error' },
    },
  ];
}
