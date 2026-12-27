import proxyaddr from 'proxy-addr';
import { parseCommaSeparatedList } from './comma-separated-list';

export function isCompilableTrustedProxyList(values: readonly string[]): boolean {
  if (values.length === 0) return true;
  try {
    proxyaddr.compile([...values]);
    return true;
  } catch {
    return false;
  }
}

export function resolveTrustedProxies(raw: string | undefined): string[] {
  const values = parseCommaSeparatedList(raw);
  return isCompilableTrustedProxyList(values) ? values : [];
}
