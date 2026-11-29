/**
 * The address a *browser* should open for a server entry. `ServerView.url` names this machine's LAN
 * address, which a viewer on a public hostname cannot reach; only a `0.0.0.0` bind is rewritten to
 * the name the page was reached at (it listens on every interface). Scheme and port are never touched.
 */

/** The fields this reads off a `ServerView`; narrowed so a test needs no whole view. */
export interface ServerLinkSource {
  /** `null` when the entry has no port. */
  url: string | null
  /** The address the entry actually binds: `127.0.0.1` for `local`, `0.0.0.0` for `lan`, else the IP. */
  bindHost: string
}

/**
 * True for `localhost`, `127.0.0.0/8`, `::1` and the IPv4-mapped IPv6 loopback spellings `URL`
 * normalises to (`[::ffff:7f00:1]`). Unlike `exposure.ts`'s `isLoopbackAddress`, `0.0.0.0`/`::` are not local.
 */
export function isLoopbackHost(host: string): boolean {
  const name = host.trim().toLowerCase()
  if (name === 'localhost' || name === '::1' || name === '[::1]')
    return true
  if (name.endsWith('.localhost'))
    return true
  // Node's `URL` gives the bracketless form to `client.ts`'s caller but brackets inside `hostname`.
  const bare = name.startsWith('[') && name.endsWith(']') ? name.slice(1, -1) : name
  // Dotted, hextet and fully expanded IPv4-mapped forms.
  if (/^::ffff:127(?:\.\d{1,3}){3}$/.test(bare))
    return true
  if (/^::ffff:(?:0:)?7f[0-9a-f]{2}:[0-9a-f]{1,4}$/.test(bare))
    return true
  if (/^(?:0{1,4}:){5}ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4}$/.test(bare))
    return true
  return /^127(?:\.\d{1,3}){3}$/.test(bare)
}

/** `url` with the host swapped for `pageHost` when provably right; anything else comes back unchanged. */
export function browserServerUrl(server: ServerLinkSource, pageHost: string): string | null {
  const { url, bindHost } = server
  // An empty host means no location to read (a non-DOM render), which is "cannot tell", not "local".
  const host = pageHost.trim()
  if (url === null || bindHost.trim() !== '0.0.0.0' || host === '' || isLoopbackHost(host))
    return url

  try {
    const parsed = new URL(url)
    // `location.hostname` brackets an IPv6 literal already; a bare one needs brackets to parse.
    const authority = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host
    const port = parsed.port.length > 0 ? `:${parsed.port}` : ''
    const path = parsed.pathname === '/' ? '' : parsed.pathname
    return `${parsed.protocol}//${authority}${port}${path}${parsed.search}${parsed.hash}`
  }
  catch {
    return url
  }
}

/** The page's hostname, or `''` with no location. Narrowed `globalThis` keeps the non-DOM type surface. */
export function pageHostname(): string {
  const location = (globalThis as { location?: { hostname?: string } }).location
  return location?.hostname ?? ''
}
