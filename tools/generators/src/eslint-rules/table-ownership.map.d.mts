export type TableAccess = 'read' | 'write';

export interface TableGrant {
  readonly accessor: string;
  readonly model: string;
  readonly reason: string;
  readonly test: string;
}

export declare const TABLE_OWNERS: Readonly<Record<string, string>>;
export declare const TABLES_WITHOUT_RLS: Readonly<Record<string, string>>;
export declare const TABLE_GRANTS: readonly TableGrant[];
