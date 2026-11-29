import type { Context, MiddlewareHandler } from 'hono'
import { isIP } from 'node:net'
import { DetailedError } from '@namesmt/utils'
import { isPublicHost } from '#src/shared/proxy-form'

/**
 * The authority a request named: `Host`, or HTTP/2's `:authority`. Never `new URL(c.req.url).host`
 * first — srvx builds that from `X-Forwarded-Host`, which a rebound page sets freely.
 */
function requestAuthority(c: Context): string | undefined {
  const host = c.req.header('host')
  if (host !== undefined)
    return host
  const node = (c.req.raw as { runtime?: { node?: { req?: { headers?: Record<string, unknown> } } } }).runtime?.node?.req
  const authority = node?.headers?.[':authority']
  if (typeof authority === 'string')
    return authority
  // Neither field (only `app.request()` in tests); a spoofed value here is still judged like any other.
  try {
    return new URL(c.req.url).host
  }
  catch {
    return undefined
  }
}

/** The hostname part of a `Host` header: port and IPv6 brackets dropped, lowercased. */
export function hostnameOf(header: string): string {
  let value = header.trim().toLowerCase()
  // Only what follows the last `@` is the host: `example.com:3999@evil.com` is `evil.com`.
  const at = value.lastIndexOf('@')
  if (at !== -1)
    value = value.slice(at + 1)
  if (value.startsWith('[')) {
    const end = value.indexOf(']')
    return value.slice(1, end === -1 ? undefined : end)
  }
  const colon = value.lastIndexOf(':')
  // A bare IPv6 literal has several colons and no port.
  if (colon !== -1 && value.indexOf(':') === colon)
    value = value.slice(0, colon)
  return value.replace(/\.$/, '')
}

function matches(hostname: string, pattern: string): boolean {
  const rule = pattern.trim().toLowerCase().replace(/\.$/, '')
  if (rule.startsWith('*.'))
    return hostname.endsWith(rule.slice(1)) && hostname.length > rule.length - 1
  return hostname === rule
}

/**
 * Whether a request's `Host` names this panel rather than a DNS-rebinding domain. IP literals and
 * names no public DNS answers are allowed; a public name must be declared or a panel proxy route.
 * A missing host is refused.
 */
export function isAllowedHost(header: string | undefined, allowed: Iterable<string>): boolean {
  if (header === undefined || header.trim() === '')
    return false
  const hostname = hostnameOf(header)
  if (isIP(hostname) !== 0 || !isPublicHost(hostname))
    return true
  for (const pattern of allowed) {
    if (matches(hostname, pattern))
      return true
  }
  return false
}

export function createHostGuard(allowed: () => Iterable<string>): MiddlewareHandler {
  return async (c, next) => {
    const authority = requestAuthority(c)
    if (!isAllowedHost(authority, allowed())) {
      const named = authority === undefined || authority.trim() === '' ? 'no host' : `host "${hostnameOf(authority)}"`
      throw new DetailedError(`${named} is not allowed — add it to control.allowedHosts in the panel's settings.json (or reach the panel by IP and add it under Global settings → Listener)`, {
        statusCode: 421,
        code: 'HOST_NOT_ALLOWED',
      })
    }
    await next()
  }
}
