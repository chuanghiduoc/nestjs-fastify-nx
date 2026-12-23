import { PROJECT } from './project.map.mjs';

const CONTRACT_EDGES_OF_BOILERPLATE = {
  notifications: ['organizations'],
  organizations: ['users'],
};

const INFRA_EDGES_OF_BOILERPLATE = {
  auth: ['database', 'i18n'],
  authorization: ['auth', 'database'],
  messaging: ['database'],
};

export function mergeEdges(base, added) {
  const importers = new Set([...Object.keys(base), ...Object.keys(added)]);
  return Object.fromEntries(
    [...importers].map((importer) => [
      importer,
      [...new Set([...(base[importer] ?? []), ...(added[importer] ?? [])])],
    ]),
  );
}

export const CONTRACT_EDGES = mergeEdges(CONTRACT_EDGES_OF_BOILERPLATE, PROJECT.contractEdges);
export const INFRA_EDGES = mergeEdges(INFRA_EDGES_OF_BOILERPLATE, PROJECT.infraEdges);
export const INFRA_NAMESPACES = Object.keys(PROJECT.infraFolders)
  .filter((folder) => folder.includes('/'))
  .map((folder) => folder.split('/')[0]);
