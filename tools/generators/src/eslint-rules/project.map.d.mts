import type { TableGrant } from './table-ownership.map.mjs';

type NamesByOwner = Readonly<Record<string, readonly string[]>>;

export interface ProjectMap {
  readonly contextVendors: NamesByOwner;
  readonly infraFolders: NamesByOwner;
  readonly packages: NamesByOwner;
  readonly adapterRoles: readonly string[];
  readonly apiFolders: readonly string[];
  readonly coreFolders: readonly string[];
  readonly sharedFiles: readonly string[];
  readonly workerApps: readonly string[];
  readonly contractEdges: NamesByOwner;
  readonly infraEdges: NamesByOwner;
  readonly tableOwners: Readonly<Record<string, string>>;
  readonly tablesWithoutRls: Readonly<Record<string, string>>;
  readonly tableGrants: readonly TableGrant[];
  readonly frozenMigrations: Readonly<Record<string, string>>;
}

export declare const PROJECT: ProjectMap;
