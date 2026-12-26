import type { ProxyConfig } from './contracts'
import { canonicalRoutePath, isPublicHost, routeKey, upstreamTarget } from './proxy-form'

/** What a route's `dnsAccount` resolves to, for the save-time check. */
export interface DnsAccountCheck {
  provider: string
  /** The provider can write a TXT record, which is the only thing a challenge needs. */
  writesTxt: boolean
  /** Credentials are stored for the account. */
  hasCredentials: boolean
}

/** An IPv4 or IPv6 address, or a CIDR range. The engine refuses its whole configuration over a leading zero. */
export function isNetwork(value: string): boolean {
  const [address, bits, ...rest] = value.split('/')
  const v4 = /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\.(?!$)|$)){4}$/.test(address!)
  const v6 = !v4 && address!.includes(':') && /^[\da-f:.]+$/i.test(address!) && URL.canParse(`http://[${address}]/`)
  return (v4 || v6) && rest.length === 0 && (bits === undefined || (/^(?:0|[1-9]\d{0,2})$/.test(bits) && Number(bits) <= (v4 ? 32 : 128)))
}

/** Cross-field problems ArkType cannot see, reported by the API before a save. */
export function validateProxyConfig(config: ProxyConfig, dnsAccount?: (ref: string, workspaceId: string) => DnsAccountCheck | null): string[] {
  const errors: string[] = []
  if (config.httpPort === config.httpsPort)
    errors.push('the http and https ports must differ')

  const advertised = new Set(config.routes.filter(route => route.tls !== 'off').map(route => route.host.toLowerCase()))
  const publicNames = [...advertised].filter(host => isPublicHost(host))
  if (publicNames.length > 0 && config.email.trim().length === 0 && !config.staging)
    errors.push(`automatic HTTPS needs an ACME account e-mail for ${publicNames.join(', ')}`)

  const seen = new Set<string>()
  const ids = new Set<string>()
  for (const route of config.routes) {
    if (ids.has(route.id))
      errors.push(`route id "${route.id}" is used twice`)
    ids.add(route.id)

    // DNS's own limits (253 per name, 63 per label); the schema pattern has no length bound.
    if (route.host.length > 253)
      errors.push(`"${route.host.slice(0, 40)}…" is ${route.host.length} characters; a hostname cannot exceed 253`)
    else if (route.host.split('.').some(label => label.length > 63))
      errors.push(`"${route.host}" has a label longer than 63 characters`)

    // A prefix is a plain path: `?`/`#` would start a query or fragment, `*` is a Caddy wildcard.
    if (/[\s?#*]/.test(canonicalRoutePath(route.path)))
      errors.push(`route "${route.id}" has a path with a space, "?", "#" or "*" in it — a prefix is a plain path like /app`)

    const key = routeKey(route)
    if (seen.has(key))
      errors.push(`"${route.host}" is routed twice`)
    seen.add(key)

    if (route.access !== undefined) {
      const { signIn, networks = [] } = route.access
      if (signIn !== true && networks.length === 0)
        errors.push(`route "${route.id}" has an access rule that lets nobody in: ask for a sign-in, name a network, or leave the rule out`)
      if (signIn === true && route.target === 'panel')
        errors.push(`route "${route.id}" leads to this panel, which has its own sign-in; limit it to networks instead`)
      const wrong = networks.filter(network => !isNetwork(network))
      if (wrong.length > 0)
        errors.push(`route "${route.id}": ${wrong.map(network => `"${network.slice(0, 60)}"`).join(', ')} is not an address or a range like 192.168.1.0/24`)
    }

    if (route.target === 'server' && (route.workspace.length === 0 || route.server.length === 0))
      errors.push(`route "${route.id}" needs a workspace and a server`)
    if (route.target === 'external' && upstreamTarget(route.url) === null) {
      errors.push(route.url.trim().length === 0
        ? `route "${route.id}" needs an upstream like http://10.0.0.5:8080`
        : `route "${route.id}" has an upstream this panel cannot use: "${route.url.slice(0, 60)}" — an http(s) host and port, at most 253 characters`)
    }

    // Caught here rather than by a challenge that fails weeks later.
    const named = route.dnsAccount.trim()
    if (named.length === 0 || dnsAccount === undefined)
      continue
    if (!config.dns01.enabled)
      errors.push(`route "${route.id}" names DNS account "${named}", but DNS-01 is switched off`)
    // The route's own workspace, which is where the challenge path looks it up too.
    const found = dnsAccount(named, route.workspace)
    if (found === null)
      errors.push(`route "${route.id}" names unknown DNS account "${named}"`)
    else if (!found.writesTxt)
      errors.push(`route "${route.id}": the "${found.provider}" account cannot write TXT records, so it cannot answer a DNS-01 challenge`)
    else if (!found.hasCredentials)
      errors.push(`route "${route.id}": the "${found.provider}" account has no credentials stored yet`)
  }
  return errors
}
