import type { Rule } from 'eslint';

type Edges = Readonly<Record<string, readonly string[]>>;

export interface CrossContextEdges {
  readonly contractEdges: Edges;
  readonly infraEdges: Edges;
  readonly infraNamespaces: readonly string[];
}

declare const rule: Rule.RuleModule;

export declare function assertAcyclic(edges: Edges): void;
export declare function createCrossContextRule(edges: CrossContextEdges): Rule.RuleModule;

export default rule;
