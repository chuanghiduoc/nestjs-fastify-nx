import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const BARREL_EXPORT = /export \{([^}]*)\} from/g;
const SHARED_IMPORT = /import \{([^}]*)\} from '@nestjs-fastify-nx\/shared'/g;
const CONTEXT_FOLDER = /^libs\/modules\/src\/[^/]+/;
const PROJECT_FOLDER = /^[^/]+\/[^/]+/;
const SHARED = 'libs/shared';

function valueNames(text, pattern) {
  return [...text.matchAll(pattern)]
    .flatMap(([, names]) => names.split(','))
    .map((name) => name.trim().split(' as ')[0])
    .filter((name) => name && !name.startsWith('type '));
}

function ownerOf(path) {
  const [owner = path] = CONTEXT_FOLDER.exec(path) ?? PROJECT_FOLDER.exec(path) ?? [];
  return owner;
}

function ownersByName(sources) {
  const owners = new Map();
  for (const [path, text] of sources) {
    const owner = ownerOf(path);
    if (owner === SHARED) continue;
    for (const name of valueNames(text, SHARED_IMPORT)) {
      owners.set(name, new Set([...(owners.get(name) ?? []), owner]));
    }
  }
  return owners;
}

export function misplacedSharedExports(barrel, sources) {
  const owners = ownersByName(sources);
  return valueNames(barrel, BARREL_EXPORT).flatMap((name) => {
    const [first, ...others] = owners.get(name) ?? [];
    if (!first) return [`${name}: no other project uses it. Remove it from the barrel.`];
    if (others.length > 0 || !CONTEXT_FOLDER.test(first)) return [];
    return [`${name}: only ${first} uses it. Move it to that context.`];
  });
}

export function loadWorkspaceSources(cwd) {
  const paths = execFileSync(
    'git',
    ['ls-files', '--cached', '--others', '--exclude-standard', '--', '*.ts', '*.mts', '*.mjs'],
    { cwd, encoding: 'utf8' },
  )
    .split('\n')
    .filter((path) => path && existsSync(join(cwd, path)));
  return new Map(paths.map((path) => [path, readFileSync(join(cwd, path), 'utf8')]));
}
