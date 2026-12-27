import type { Rule } from 'eslint';
import type { TableAccess } from './table-ownership.map.mjs';

export declare function accessorOf(filename: string): string | undefined;
export declare function rawSqlTables(
  sql: string,
  defaultMode: TableAccess,
): Map<string, TableAccess>;
export declare function typesOf(
  context: Rule.RuleContext,
  ruleName: string,
): {
  readonly typeNameOf: (node: Rule.Node) => string | undefined;
};
