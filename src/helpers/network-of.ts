import net from 'node:net'

/**
 * The network an address belongs to: `/24` for IPv4 and `/64` for IPv6, so a new lease or a
 * temporary IPv6 address is not a new place. `null` for this machine, or for no address.
 */
export function networkOf(ip: string | null): string | null {
  const address = ip?.replace(/%.*$/, '').replace(/^::ffff:(?=\d+\.)/i, '').toLowerCase() ?? ''
  if (net.isIPv4(address))
    return address.startsWith('127.') ? null : `${address.split('.').slice(0, 3).join('.')}.0/24`
  if (!net.isIPv6(address) || address === '::1')
    return null
  const [head = '', tail] = address.split('::')
  const left = head === '' ? [] : head.split(':')
  const right = tail === undefined || tail === '' ? [] : tail.split(':')
  const groups = [...left, ...Array.from<string>({ length: Math.max(0, 8 - left.length - right.length) }).fill('0'), ...right]
  return `${groups.slice(0, 4).map(group => Number.parseInt(group, 16).toString(16)).join(':')}::/64`
}
