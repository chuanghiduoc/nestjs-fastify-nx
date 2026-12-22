import type { Rule } from 'eslint';
import type { TypeChecker } from 'typescript';
import type { TableAccess } from './table-ownership.map.mjs';

export declare const RAW_METHODS: ReadonlyMap<string, TableAccess>;
export declare function accessorOf(filename: string): string | undefined;
export declare function rawSqlTables(
  sql: string,
  methodMode: TableAccess,
): Map<string, TableAccess>;
export declare function typesOf(
  context: Rule.RuleContext,
  ruleName: string,
): {
  readonly checker: TypeChecker;
  readonly typeNameOf: (node: Rule.Node) => string | undefined;
  readonly isPrismaClient: (node: Rule.Node) => boolean;
};
