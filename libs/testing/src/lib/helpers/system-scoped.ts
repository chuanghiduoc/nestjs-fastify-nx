interface SystemScope {
  runAsSystem<R>(fn: () => Promise<R>): Promise<R>;
}

export function systemScoped<T extends object>(scope: SystemScope, target: T): T {
  return new Proxy(target, {
    get(instance, property, receiver) {
      const member: unknown = Reflect.get(instance, property, receiver);
      if (typeof member !== 'function') return member;
      return (...args: unknown[]) =>
        scope.runAsSystem(() => Promise.resolve(Reflect.apply(member, instance, args) as unknown));
    },
  });
}
