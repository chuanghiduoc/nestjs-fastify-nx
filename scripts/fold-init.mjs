import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const MIGRATIONS = join(ROOT, 'prisma/migrations');
const APP_MIGRATIONS = join(MIGRATIONS, 'app');
const INIT_NAME = '20260501T0000_init';
const INIT = join(APP_MIGRATIONS, INIT_NAME);
const PRISMA_CLI = join(ROOT, 'node_modules/prisma', 'package.json');

const TRIGRAM_INDEX =
  /^ {6}this\.createIndex\(\{\n(?: {8}.*\n)*? {8}index: '\w+_trgm_idx',\n(?: {8}.*\n)*? {6}\}\),\n/gm;
const SQL_IMPORT = "import { readFileSync } from 'node:fs';\n";
const SQL_OPERATION = `      rawSql({
        id: 'init.sql',
        label: 'Run init.sql',
        operationClass: 'additive',
        target: { id: 'postgres' },
        precheck: [],
        execute: [
          {
            description: 'run init.sql',
            sql: readFileSync(new URL('init.sql', import.meta.url), 'utf8').replaceAll('\\r\\n', '\\n'),
          },
        ],
        postcheck: [],
      }),
    ];
  }
}
`;

function prisma(...args) {
  const { bin } = JSON.parse(readFileSync(PRISMA_CLI, 'utf8'));
  const entry = join(ROOT, 'node_modules/prisma', typeof bin === 'string' ? bin : bin.prisma);
  execFileSync(process.execPath, [entry, ...args], {
    cwd: ROOT,
    stdio: 'inherit',
    env: { ...process.env, CI: 'true' },
  });
}

function assertOnlyInit() {
  const others = readdirSync(APP_MIGRATIONS).filter(
    (name) => /^\d{8}T/.test(name) && name !== INIT_NAME,
  );
  if (others.length === 0) return;
  throw new Error(
    `Folding rewrites init, but later migrations exist: ${others.join(', ')}. Plan a new migration instead.`,
  );
}

function withInitSql(source) {
  const trigramFree = source.replace(TRIGRAM_INDEX, '');
  const marker = '    ];\n  }\n}\n';
  if (!trigramFree.includes(marker)) throw new Error('The planned migration has an unknown shape');
  return trigramFree
    .replace(/^(#!.*\n)/, `$1${SQL_IMPORT}`)
    .replace(
      "} from '@prisma/orm-postgres/migration';",
      "  rawSql,\n} from '@prisma/orm-postgres/migration';",
    )
    .replace(marker, SQL_OPERATION);
}

assertOnlyInit();
prisma('contract', 'emit');

const backup = mkdtempSync(join(ROOT, 'prisma/.fold-'));
try {
  renameSync(APP_MIGRATIONS, join(backup, 'app'));
  if (existsSync(join(MIGRATIONS, 'snapshots'))) {
    renameSync(join(MIGRATIONS, 'snapshots'), join(backup, 'snapshots'));
  }
  prisma('migration', 'plan', '--name', 'init', '--from', '@empty');
  const [planned] = readdirSync(APP_MIGRATIONS).filter((name) => name.endsWith('_init'));
  if (!planned) throw new Error('prisma migration plan wrote no init migration');
  renameSync(join(APP_MIGRATIONS, planned), INIT);
  renameSync(join(backup, 'app', INIT_NAME, 'init.sql'), join(INIT, 'init.sql'));
  const migration = join(INIT, 'migration.ts');
  writeFileSync(migration, withInitSql(readFileSync(migration, 'utf8')));
  execFileSync(process.execPath, [migration], { cwd: ROOT, stdio: 'inherit' });
} catch (error) {
  if (
    existsSync(join(INIT, 'init.sql')) &&
    !existsSync(join(backup, 'app', INIT_NAME, 'init.sql'))
  ) {
    renameSync(join(INIT, 'init.sql'), join(backup, 'app', INIT_NAME, 'init.sql'));
  }
  for (const folder of ['app', 'snapshots']) {
    if (!existsSync(join(backup, folder))) continue;
    rmSync(join(MIGRATIONS, folder), { recursive: true, force: true });
    renameSync(join(backup, folder), join(MIGRATIONS, folder));
  }
  throw error;
} finally {
  rmSync(backup, { recursive: true, force: true });
}
prisma('migration', 'check');
