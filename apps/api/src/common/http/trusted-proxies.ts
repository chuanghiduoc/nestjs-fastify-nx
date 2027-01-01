import proxyaddr from 'proxy-addr';
import { parseCommaSeparatedList } from './comma-separated-list';

const NO_PROXY = 'none';

export function trustedProxyAddresses(values: readonly string[]): string[] {
  const statesNoProxy = values.length === 1 && values[0]?.toLowerCase() === NO_PROXY;
  return statesNoProxy ? [] : [...values];
}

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
  const values = trustedProxyAddresses(parseCommaSeparatedList(raw));
  return isCompilableTrustedProxyList(values) ? values : [];
}
