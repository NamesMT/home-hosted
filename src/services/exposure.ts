import type { ControlConfig, ProxyConfig } from '#src/shared/contracts'
import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import { invocation } from '#src/cli/io'
import { isExposed } from '#src/helpers/bind'
import { upstreamTarget } from '#src/shared/proxy-form'

export interface ExposureState {
  /** The control panel listens beyond loopback. */
  exposed: boolean
  /** Non-null when that exposure is not backed by a password. */
  blockedReason: string | null
}
/** The command a refusal names, spelled the way this process was invoked (`--home` included). */
function setSecretCommand(): string {
  return `\`${invocation()} account secret <id>\``
}

/** With no account yet, the fix is to create one; `account secret` would name an id that does not exist. */
function createAccountCommand(): string {
  return `\`${invocation()} account create admin\``
}

/** Require authentication and a custom secret on every non-loopback listener. */
export function checkExposure(control: ControlConfig, passwordSet: boolean, usingDefaultPassword = false): ExposureState {
  const exposed = isExposed(control.host)
  if (!exposed)
    return { exposed, blockedReason: null }

  if (!control.auth.enabled && !passwordSet) {
    return {
      exposed,
      blockedReason: `the control panel is bound to ${control.host} but authentication is disabled and no account can sign in`,
    }
  }
  if (!control.auth.enabled) {
    return { exposed, blockedReason: `the control panel is bound to ${control.host} but authentication is disabled` }
  }
  if (!passwordSet) {
    return {
      exposed,
      blockedReason: `can't listen on ${control.host} before an account exists — create one with ${createAccountCommand()}`,
    }
  }
  if (usingDefaultPassword) {
    return {
      exposed,
      blockedReason: `can't listen on ${control.host} while the panel still has its first-run secret — run ${setSecretCommand()} or change it in Global settings → Accounts`,
    }
  }
  return { exposed, blockedReason: null }
}

/** A proxy route to the panel is the same exposure as the listener, so it answers to the same bar. */
export function checkProxyExposure(
  proxy: ProxyConfig,
  authEnabled: boolean,
  passwordSet: boolean,
  usingDefaultPassword = false,
  /** The ports the panel listens on (live, and configured): an `external` route dialing one on this machine is a panel route. */
  panelPorts: readonly number[] = [],
  /**
   * Names an engine configuration serves the panel at. They count even with the proxy switched off or
   * the route gone: a stop or an apply that failed leaves the engine serving them.
   */
  documentHosts: readonly string[] = [],
): string | null {
  // Every enabled route to the panel whatever its `tls` (plain HTTP is exposure too), including an
  // `external` route whose upstream is the panel's own listener.
  const panelRoutes = proxy.routes.filter(route => proxy.enabled && route.enabled
    && (route.target === 'panel' || (route.target === 'external' && dialsPanel(route.url, panelPorts))))
  const names = new Set([...panelRoutes.map(route => route.host), ...documentHosts])
  if (names.size === 0)
    return null

  const hosts = [...names].join(', ')
  const guarded = authEnabled && passwordSet && !usingDefaultPassword
  if (!proxy.enabled && !guarded)
    return `the reverse proxy is switched off, but its engine still serves the control panel at ${hosts} — stop it before removing the panel's authentication`
  if (!authEnabled && !passwordSet)
    return `the reverse proxy would serve the control panel at ${hosts} but authentication is disabled and no account can sign in`
  if (!authEnabled)
    return `the reverse proxy would serve the control panel at ${hosts} but authentication is disabled`
  if (!passwordSet)
    return `the reverse proxy can't serve the control panel at ${hosts} before an account exists — create one with ${createAccountCommand()}`
  if (usingDefaultPassword)
    return `the reverse proxy can't serve the control panel at ${hosts} while it still has its first-run secret — run ${setSecretCommand()} or change it in Global settings → Accounts`
  return null
}

/** Loopback in every spelling a resolved address can come back as, IPv6-mapped forms included. */
function isLoopbackAddress(address: string): boolean {
  const bare = address.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/%.*$/, '')
  // A resolver answers `::ffff:127.0.0.1` where a URL holds `::ffff:7f00:1`; the URL parser gives one spelling.
  const value = isIP(bare) === 6 ? new URL(`http://[${bare}]/`).hostname.slice(1, -1) : bare
  return value === '::1'
    || value === '::'
    || value === '0.0.0.0'
    || value === 'localhost'
    || value.endsWith('.localhost')
    || /^127(?:\.\d{1,3}){3}$/.test(value)
    // IPv4-mapped loopback.
    || /^::ffff:(?:7f[0-9a-f]{2}:[0-9a-f]{1,4}|0:0)$/.test(value)
}

/**
 * The upstream's hostname and port, without dialling anything, through the same parser the engine's
 * render uses — an upstream it refuses is never served, so it is not exposure either.
 */
function upstreamOf(upstream: string): { host: string, port: number } | null {
  const target = upstreamTarget(upstream)
  if (target === null)
    return null
  const host = target.host.replace(/^\[|\]$/g, '').replace(/\.$/, '')
  return host.length === 0 ? null : { host, port: target.port }
}

/** A failure is remembered briefly, so a resolver outage does not keep a legitimate route refused. */
const RESOLUTION_TTL_MS = 5 * 60_000
const RESOLUTION_FAILURE_TTL_MS = 30_000
/** A resolver that has not answered by then is treated as a failure, which fails closed. */
const RESOLUTION_TIMEOUT_MS = 2_000

/** Upstream hostname answers; `null` means "does not resolve", which counts as pointing at the panel. */
const resolved = new Map<string, { addresses: string[] | null, at: number }>()

type UpstreamResolver = (host: string) => Promise<string[] | null>

const systemResolver: UpstreamResolver = async (host) => {
  const answers = await Promise.race([
    lookup(host, { all: true, verbatim: true }),
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error('dns timeout')), RESOLUTION_TIMEOUT_MS).unref()),
  ])
  // An empty answer is no answer: a failure, not a harmless host.
  return answers.length === 0 ? null : answers.map(answer => answer.address)
}

let resolveHost: UpstreamResolver = systemResolver

/** Test seam: replaces the resolver and drops every cached answer. */
export function setUpstreamResolver(next?: UpstreamResolver): void {
  resolveHost = next ?? systemResolver
  resolved.clear()
}

/** Never throws: every failure is `null`, which the exposure decision reads as the panel (fail closed). */
async function resolveUpstream(host: string): Promise<string[] | null> {
  const cached = resolved.get(host)
  if (cached !== undefined) {
    const ttl = cached.addresses === null ? RESOLUTION_FAILURE_TTL_MS : RESOLUTION_TTL_MS
    if (Date.now() - cached.at < ttl)
      return cached.addresses
  }
  let addresses: string[] | null = null
  try {
    addresses = await resolveHost(host)
  }
  catch {
    addresses = null
  }
  // Sweep stale answers so a long-lived panel does not keep every hostname it was ever asked about.
  const now = Date.now()
  for (const [name, entry] of resolved) {
    if (now - entry.at >= RESOLUTION_TTL_MS)
      resolved.delete(name)
  }
  resolved.set(host, { addresses, at: now })
  return addresses
}

/**
 * Warms `dialsPanel`'s cache for every `external` upstream. The predicate stays synchronous so a save
 * never waits on DNS; the paths that can await resolve here first.
 */
export async function primeUpstreamResolutions(proxy: ProxyConfig): Promise<void> {
  await primeUpstreams(proxy.routes.flatMap(route => route.target === 'external' ? [route.url] : []))
}

/** The same, for upstreams that are not in the route table. */
export async function primeUpstreams(upstreams: readonly string[]): Promise<void> {
  const hosts = new Set<string>()
  for (const value of upstreams) {
    const upstream = upstreamOf(value)
    if (upstream !== null && isIP(upstream.host) === 0)
      hosts.add(upstream.host)
  }
  await Promise.all([...hosts].map(host => resolveUpstream(host)))
}

/**
 * True when `upstream` names this machine on one of `panelPorts`. A name that does not resolve, or is
 * not cached yet, counts too: wrongly publishing the panel is far worse than a refused save.
 */
export function dialsPanel(upstream: string, panelPorts: readonly number[]): boolean {
  if (panelPorts.length === 0)
    return false
  const parsed = upstreamOf(upstream)
  if (parsed === null)
    return false
  if (!panelPorts.includes(parsed.port))
    return false
  const { host } = parsed
  if (isLoopbackAddress(host))
    return true
  if (isIP(host) !== 0)
    return false
  const cached = resolved.get(host)
  if (cached === undefined) {
    // Answer "yes" now and resolve in the background for the next read. Still `.catch`-ed: an
    // unhandled rejection ends Node 24.
    void resolveUpstream(host).catch(() => undefined)
    return true
  }
  if (cached.addresses === null)
    return true
  return cached.addresses.some(address => isLoopbackAddress(address))
}

/**
 * `trustProxy: true` takes the client address from a caller-controlled `x-forwarded-for`, so the
 * per-address login lockout can be dodged. A warning, not a refusal: `true` has legitimate uses.
 */
export function proxyTrustWarning(control: ControlConfig): string | null {
  // `'loopback'` only trusts the header from a loopback peer, so it is not the dangerous case.
  if (control.auth.trustProxy !== true || !isExposed(control.host))
    return null
  return `auth.trustProxy is on while the panel is bound to ${control.host}: the client address comes from `
    + `the caller's own x-forwarded-for header, so the login lockout (maxLoginAttempts/lockoutMs) counts `
    + `per forged address and can be bypassed. Keep the bind on local with the proxy on this machine, or `
    + `put an authenticating gateway in front`
}
