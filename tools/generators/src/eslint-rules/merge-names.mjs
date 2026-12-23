export function mergeNames(base, added) {
  const owners = new Set([...Object.keys(base), ...Object.keys(added)]);
  return Object.fromEntries(
    [...owners].map((owner) => [
      owner,
      [...new Set([...(base[owner] ?? []), ...(added[owner] ?? [])])],
    ]),
  );
}
