const namesOf = (names, owner) => (Object.hasOwn(names, owner) ? names[owner] : []);

export function mergeNames(base, added) {
  const owners = new Set([...Object.keys(base), ...Object.keys(added)]);
  return Object.fromEntries(
    [...owners].map((owner) => [
      owner,
      [...new Set([...namesOf(base, owner), ...namesOf(added, owner)])],
    ]),
  );
}
