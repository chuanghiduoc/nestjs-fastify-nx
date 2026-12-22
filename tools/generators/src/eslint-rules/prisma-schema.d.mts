export interface PrismaModel {
  readonly table: string;
  readonly relations: ReadonlyMap<string, string>;
  readonly hasTenant: boolean;
}

export type PrismaModels = ReadonlyMap<string, PrismaModel>;

export declare const SCHEMA_URL: URL;
export declare function parsePrismaSchema(text: string): PrismaModels;
export declare function loadTenantTables(): ReadonlySet<string>;
export declare function assertTenantTablesAreProtected(
  models: PrismaModels,
  protectedTables: ReadonlySet<string>,
  reasons: Readonly<Record<string, string>>,
): void;
export declare function loadPrismaSchema(url?: URL): PrismaModels;
