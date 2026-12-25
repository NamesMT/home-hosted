import os from 'node:os'

export function requestIp(c: { req: { raw: unknown } }): string | null {
  // srvx resolves this hop-aware from `trustProxy` + x-forwarded-for.
  const raw = c.req.raw as { ip?: string } | undefined
  return raw?.ip ?? null
}

function isLoopback(address: string | null): boolean {
  if (!address)
    return false
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1'
}

/**
 * Headers a proxy adds; their presence means the TCP peer is a relay. A heuristic, not a guarantee:
 * a proxy that strips them all looks local. The whole `x-forwarded-*` family is listed.
 */
const FORWARDING_HEADERS = [
  'forwarded',
  'x-forwarded-for',
  'x-real-ip',
  'x-forwarded-proto',
  'x-forwarded-host',
  'x-forwarded-port',
  'x-forwarded-prefix',
]

function isRelayed(c: { req: { raw: unknown } }): boolean {
  const headers = (c.req.raw as { headers?: Headers } | undefined)?.headers
  return headers !== undefined && FORWARDING_HEADERS.some(name => headers.has(name))
}

/** Whether the request was made on this machine, by something that did not relay it. */
export function isLoopbackRequest(c: { req: { raw: unknown } }): boolean {
  return !isRelayed(c) && isLoopback(requestIp(c))
}

/**
 * Whether the peer has one of this machine's own addresses: how a local caller looks to a panel bound
 * to a LAN address alone. It grants nothing — only `isLoopbackRequest` may.
 */
export function isOwnAddressRequest(c: { req: { raw: unknown } }): boolean {
  return !isRelayed(c) && isOwnAddress(requestIp(c))
}

export function isOwnAddress(ip: string | null): boolean {
  const own = ip?.replace(/^::ffff:/, '')
  return own !== undefined && Object.values(os.networkInterfaces()).some(addresses => addresses?.some(({ address }) => address === own))
}
