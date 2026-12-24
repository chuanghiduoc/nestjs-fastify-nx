import { generateFiles } from '@nx/devkit';
import type { Tree } from '@nx/devkit';
import * as path from 'path';

export const PERMISSION_CATALOG = 'libs/shared/src/lib/permission-catalog';
export const PERMISSION_CATALOG_INDEX = `${PERMISSION_CATALOG}/index.ts`;

const RESOURCE_TYPE_PATTERN = /^[a-z][a-z0-9_]*$/;

export type PermissionAction = 'read' | 'create';

export interface PermissionRegistration {
  readonly constantName: string;
  readonly fileName: string;
  readonly actions: readonly PermissionAction[];
}

export function registerPermissions(tree: Tree, registration: PermissionRegistration): void {
  const { constantName, fileName, actions } = registration;
  const resourceType = constantName.toLowerCase();
  if (!RESOURCE_TYPE_PATTERN.test(resourceType)) {
    throw new Error(`Resource type "${resourceType}" must be snake_case.`);
  }

  const index = tree.read(PERMISSION_CATALOG_INDEX, 'utf-8');
  if (index === null) {
    throw new Error(`Cannot register permissions: "${PERMISSION_CATALOG_INDEX}" does not exist.`);
  }

  const definition = `${PERMISSION_CATALOG}/${fileName}.ts`;
  if (tree.exists(definition) || index.includes(`{ ${constantName} }`)) {
    throw new Error(`Cannot register permissions: ${constantName} already exists in the catalog.`);
  }

  generateFiles(tree, path.join(import.meta.dirname, 'files-permissions'), PERMISSION_CATALOG, {
    constantName,
    fileName,
    resourceType,
    actions,
    template: '',
  });
  tree.write(
    PERMISSION_CATALOG_INDEX,
    withSortedLine(index, `export { ${constantName} } from './${fileName}';`),
  );
}

function withSortedLine(source: string, line: string): string {
  const lines = source.split('\n').filter((existing) => existing !== '');
  return `${[...lines, line].sort().join('\n')}\n`;
}
