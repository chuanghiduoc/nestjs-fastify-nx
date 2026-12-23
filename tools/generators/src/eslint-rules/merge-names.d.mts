type NamesByOwner = Readonly<Record<string, readonly string[]>>;

export declare function mergeNames(
  base: NamesByOwner,
  added: NamesByOwner,
): Record<string, string[]>;
