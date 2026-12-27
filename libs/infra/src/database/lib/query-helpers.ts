export function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

export function startsWithPattern(value: string): string {
  return `${escapeLikePattern(value)}%`;
}

export function containsPattern(value: string): string {
  return `%${escapeLikePattern(value)}%`;
}

export function jsonObjectOrEmpty(raw: unknown): Record<string, unknown> {
  return typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? { ...raw } : {};
}
