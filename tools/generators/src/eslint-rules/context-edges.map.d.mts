type Edges = Readonly<Record<string, readonly string[]>>;

export declare const CONTRACT_EDGES: Edges;
export declare const INFRA_EDGES: Edges;
export declare const INFRA_NAMESPACES: readonly string[];
export declare function mergeEdges(base: Edges, added: Edges): Record<string, string[]>;
