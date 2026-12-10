import { isIPv6 } from 'node:net';

const IPV6_GROUPS = 8;
const NETWORK_GROUPS = 4;
const IPV4_MAPPED = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i;

function groupsOf(part: string): string[] {
  if (part === '') return [];
  return part.split(':').flatMap((group) => (group.includes('.') ? ['0', '0'] : [group]));
}

function expandGroups(address: string): string[] {
  const [head, tail] = address.split('::');
  const leading = groupsOf(head);
  if (tail === undefined) return leading;
  const trailing = groupsOf(tail);
  const filler = Array<string>(IPV6_GROUPS - leading.length - trailing.length).fill('0');
  return [...leading, ...filler, ...trailing];
}

export function clientNetworkKey(ip: string): string {
  if (!isIPv6(ip)) return ip;
  const address = ip.split('%', 1)[0];
  const mapped = IPV4_MAPPED.exec(address);
  if (mapped) return mapped[1];
  const network = expandGroups(address)
    .slice(0, NETWORK_GROUPS)
    .map((group) => Number.parseInt(group, 16).toString(16));
  return `${network.join(':')}::/64`;
}
