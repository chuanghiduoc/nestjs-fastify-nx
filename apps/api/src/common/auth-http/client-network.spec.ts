import { describe, expect, it } from 'vitest';
import { clientNetworkKey } from './client-network';

describe('clientNetworkKey', () => {
  it('keeps an IPv4 address as its own key', () => {
    expect(clientNetworkKey('203.0.113.7')).toBe('203.0.113.7');
  });

  it('keys an IPv4-mapped IPv6 address by the IPv4 address', () => {
    expect(clientNetworkKey('::ffff:203.0.113.7')).toBe('203.0.113.7');
  });

  it.each([
    ['2001:db8:12:34:aaaa:bbbb:cccc:dddd', '2001:db8:12:34::/64'],
    ['2001:db8:12:34::1', '2001:db8:12:34::/64'],
    ['2001:0DB8:0012:0034:0:0:0:1', '2001:db8:12:34::/64'],
    ['2001:db8::1', '2001:db8:0:0::/64'],
    ['::1', '0:0:0:0::/64'],
    ['fe80::1%eth0', 'fe80:0:0:0::/64'],
    ['64:ff9b::203.0.113.7', '64:ff9b:0:0::/64'],
    ['2001:db8:12:34:5:6:203.0.113.7', '2001:db8:12:34::/64'],
  ])('keys %s by its /64 network', (ip, key) => {
    expect(clientNetworkKey(ip)).toBe(key);
  });

  it('gives two addresses of one /64 the same key and another /64 a different one', () => {
    const first = clientNetworkKey('2001:db8:12:34::1');

    expect(clientNetworkKey('2001:db8:12:34:ffff:ffff:ffff:ffff')).toBe(first);
    expect(clientNetworkKey('2001:db8:12:35::1')).not.toBe(first);
  });

  it('returns a value that is not an address unchanged', () => {
    expect(clientNetworkKey('unknown')).toBe('unknown');
  });
});
