import { mergeNames } from './merge-names.mjs';
import { PROJECT } from './project.map.mjs';

const CONTRACT_EDGES_OF_BOILERPLATE = {
  notifications: ['organizations'],
  organizations: ['users'],
  users: ['sessions'],
};

const INFRA_EDGES_OF_BOILERPLATE = {
  auth: ['database', 'i18n'],
  authorization: ['auth', 'database'],
  messaging: ['database'],
};

export const CONTRACT_EDGES = mergeNames(CONTRACT_EDGES_OF_BOILERPLATE, PROJECT.contractEdges);
export const INFRA_EDGES = mergeNames(INFRA_EDGES_OF_BOILERPLATE, PROJECT.infraEdges);
export const INFRA_NAMESPACES = Object.keys(PROJECT.infraFolders)
  .filter((folder) => folder.includes('/'))
  .map((folder) => folder.split('/')[0]);
