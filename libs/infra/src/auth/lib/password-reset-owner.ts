const owners = new WeakMap<Request, string>();

export function recordPasswordReset(
  { user }: { user: { email: string } },
  request?: Request,
): Promise<void> {
  if (request) owners.set(request, user.email);
  return Promise.resolve();
}

export function emailOfPasswordReset(request: Request): string | undefined {
  return owners.get(request);
}
