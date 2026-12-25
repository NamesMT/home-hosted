import type { ProxyAdminTransport } from '#src/providers/proxy'
import type { ProxyConfig, ProxyTlsMode } from '#src/shared/contracts'
import { canonicalRoutePath, isPublicHost, routeHostKey } from '#src/shared/proxy-form'

export interface ProxyUpstreamRoute {
  host: string
  path: string
  /** `host:port` the engine forwards to. */
  dial: string
  /** The upstream speaks TLS (the panel itself may). */
  upstreamTls: boolean
  /** Its certificate is not verified: the panel's own self-signed listener, or a route's opt-in. */
  upstreamSkipVerify?: boolean
  tls: ProxyTlsMode
  /** The handshake for this name can complete: a certificate is there or will be. */
  certificateReady: boolean
}

export interface ProxyConfigInput {
  config: ProxyConfig
  admin: ProxyAdminTransport
  /** Where certificates and other engine state live; never a home directory. */
  engineDir: string
  routes: ProxyUpstreamRoute[]
  /** PEM pairs `tls: "manual"` may serve; `tags` carry a content fingerprint, so a pair replaced in place changes the config. */
  manual: Array<{ certificate: string, key: string, tags?: string[] }>
  /** Without it the engine registers an account with no contact address and cannot use staging. */
  acme: { email: string, staging: boolean, subjects: string[] }
  /** Absent: HTTP-01/TLS-ALPN-01 for every name. One policy per DNS account, grouped by the caller. */
  dns01?: {
    /** The panel's ACMEProxy endpoint, e.g. `http://127.0.0.1:3999/_acme`. */
    endpoint: string
    username: string
    password: string
    /** Nameservers the engine checks the record against; empty leaves it to Caddy. */
    resolvers: string[]
    policies: Array<{
      account: string
      provider: string
      subjects: string[]
    }>
  }
}

/** The ACME staging directory: untrusted certificates, and no rate limit burnt. */
const ACME_STAGING = 'https://acme-staging-v02.api.letsencrypt.org/directory'

/** The name served to a visitor with no SNI (a bare IP) or an unknown one; Caddy's own CA issues it. */
export const FALLBACK_NAME = 'hh-fallback.invalid'

/** The DNS-01 block: the engine holds no DNS credentials, it asks the panel over ACMEProxy. */
function challengeBlock(dns01: NonNullable<ProxyConfigInput['dns01']>): Record<string, unknown> {
  return {
    challenges: {
      dns: {
        provider: {
          name: 'acmeproxy',
          endpoint: dns01.endpoint,
          username: dns01.username,
          password: dns01.password,
        },
        // Only when asked for: an empty list would otherwise mean "no resolver".
        ...(dns01.resolvers.length > 0 ? { resolvers: dns01.resolvers } : {}),
      },
    },
  }
}

/**
 * ACME, then the engine's own CA as a last resort, so a missing certificate is an untrusted handshake
 * rather than a dead connection. No ZeroSSL: it needs an EAB key the panel does not collect.
 */
function acmeIssuers(acme: ProxyConfigInput['acme'], challenge: Record<string, unknown> = {}): Array<Record<string, unknown>> {
  return [
    {
      module: 'acme',
      ...(acme.email.length > 0 ? { email: acme.email } : {}),
      ...(acme.staging ? { ca: ACME_STAGING } : {}),
      ...challenge,
    },
    { module: 'internal' },
  ]
}

/** The notice page interpolates a hostname from a possibly hand-edited config, so it is escaped. */
function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/** The one page shell both visitor-facing pages use. */
function htmlPage(title: string, heading: string, body: string): string {
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title>
<style>
  :root { color-scheme: light dark }
  body { margin: 0; min-height: 100dvh; display: grid; place-items: center; font: 15px/1.6 system-ui, sans-serif }
  main { max-width: 34rem; padding: 2rem }
  h1 { font-size: 1.15rem; margin: 0 0 .75rem }
  p { margin: 0 0 .75rem }
  code { font-family: ui-monospace, monospace; font-size: .9em }
  footer { color: #888; font-size: .85em }
</style></head>
<body><main>
  <h1>${heading}</h1>
${body}
</main></body></html>`
}

/** The page for a hostname no route claims, on both ports. */
function notConfiguredPage(): string {
  return htmlPage(
    'No route for this hostname',
    'This route is not configured for any target yet',
    `  <p>No route in <strong>home-hosted</strong>'s reverse proxy claims the hostname you
  reached, so there is nothing here to serve.</p>
  <p>Add a route for it under <strong>Others → Reverse Proxy</strong>, or check that you
  reached the hostname you meant to.</p>
  <footer>home-hosted reverse proxy</footer>`,
  )
}

/** The catch-all: it answers last, so every configured route wins over it. */
function notConfiguredRoute(): Record<string, unknown> {
  return {
    handle: [{
      handler: 'static_response',
      status_code: 404,
      headers: {
        'content-type': ['text/html; charset=utf-8'],
        'cache-control': ['no-store'],
        'vary': ['Host'],
      },
      body: notConfiguredPage(),
    }],
  }
}

/** The page a visitor gets when a name has no certificate yet and HTTPS cannot work. */
function noticePage(host: string, httpPort: number, httpsPort: number): string {
  const safeHost = escapeHtml(host)
  return htmlPage(
    escapeHtml(`Certificate not ready — ${host}`),
    escapeHtml(`No certificate yet for ${host}`),
    `  <p>This hostname is routed, but the certificate authority has not issued a certificate
  for it yet, so HTTPS cannot complete a handshake. The engine keeps trying in the
  background and will serve the name as soon as it succeeds.</p>
  <p>The usual cause is that the CA cannot reach this machine: with the proxy on
  <code>${httpPort}</code>/<code>${httpsPort}</code>, forward <code>80 → ${httpPort}</code>
  and <code>443 → ${httpsPort}</code> on your router. Otherwise <code>http://${safeHost}</code>
  will keep landing here.</p>
  <footer>Details, and the engine's own reason, are in the panel: Others → Reverse Proxy.</footer>`,
  )
}

/** The same match minus the ACME HTTP-01 path, which is always at the host root (RFC 8555 §8.3). */
function matchForWithoutChallenge(route: ProxyUpstreamRoute): Record<string, unknown> {
  return { ...matchFor(route), not: [{ path: ['/.well-known/acme-challenge/*'] }] }
}

/** The whole host: certificate readiness belongs to the hostname, not the route's prefix. */
function noticeMatcher(host: string): Record<string, unknown> {
  return { host: [host], not: [{ path: ['/.well-known/acme-challenge/*'] }] }
}

function prefixLength(route: ProxyUpstreamRoute): number {
  return canonicalRoutePath(route.path).length
}

function matchFor(route: ProxyUpstreamRoute): Record<string, unknown> {
  const match: Record<string, unknown> = { host: [routeHostKey(route.host)] }
  // The canonical form the clash check (`routeKey`) reads too.
  const base = canonicalRoutePath(route.path)
  if (base.length > 0)
    match.path = [base, `${base}/*`]
  return match
}

function proxyHandler(route: ProxyUpstreamRoute): Record<string, unknown> {
  return {
    handler: 'reverse_proxy',
    upstreams: [{ dial: route.dial }],
    // Caddy decides https from the port alone, so a TLS upstream is said explicitly. Its certificate
    // is verified unless the route opted out (or it is the panel's own self-signed listener).
    ...(route.upstreamTls
      ? { transport: { protocol: 'http', tls: route.upstreamSkipVerify === true ? { insecure_skip_verify: true } : {} } }
      : {}),
  }
}

/** The ports a rendered configuration actually listens on; the applied record and the port preflight both read this. */
export function boundPorts(rendered: Record<string, unknown>): number[] {
  const servers = (rendered.apps as { http?: { servers?: Record<string, { listen?: string[] }> } } | undefined)?.http?.servers
  if (servers === undefined)
    return []
  return Object.values(servers)
    .flatMap(server => server.listen ?? [])
    .map(listen => Number.parseInt(listen.replace(/^.*:/, ''), 10))
    .filter(port => Number.isInteger(port))
}

/**
 * The engine's admin block for one transport. Its own function because a stored revision is
 * re-rendered with the *current* one on revert: on Windows the admin port is chosen per start.
 */
export function adminBlock(admin: ProxyAdminTransport): Record<string, unknown> {
  if (admin.kind === 'unix')
    return { config: { persist: false }, listen: `unix/${admin.path}` }
  // No auth on the admin API, so a loopback listener still refuses a browser
  // from another origin. Our own client sends the matching `Origin`.
  return { config: { persist: false }, listen: `${admin.host}:${admin.port}`, enforce_origin: true, origins: [admin.origin] }
}

/**
 * The whole engine configuration. Two servers: TLS for the names that ask for it, and cleartext for
 * HTTP-01, plaintext routes and our own redirect (which carries `httpsPort`, not necessarily 443).
 */
export function renderCaddyConfig(input: ProxyConfigInput): Record<string, unknown> {
  const { config, admin, engineDir } = input
  // Caddy stops at the first terminal match: most specific prefix first, stable for equal ones.
  const routes = [...input.routes].sort((left, right) => prefixLength(right) - prefixLength(left))
  const managed = routes.filter(route => route.tls !== 'off')
  const plain = routes.filter(route => route.tls === 'off')
  const suffix = config.httpsPort === 443 ? '' : `:${config.httpsPort}`

  const servers: Record<string, unknown> = {}
  if (managed.length > 0) {
    servers.https = {
      listen: [`:${config.httpsPort}`],
      // A visitor with no SNI (a bare IP) or an unrouted name still gets a handshake,
      // served by Caddy's own CA, and then the catch-all page below.
      tls_connection_policies: [{ default_sni: FALLBACK_NAME }],
      routes: [
        ...managed.map(route => ({ match: [matchFor(route)], handle: [proxyHandler(route)], terminal: true })),
        // Named so Caddy manages it, which is what makes it issue the certificate the
        // policy above falls back to. Nothing is served from it but the same page.
        { match: [{ host: [FALLBACK_NAME] }], ...notConfiguredRoute(), terminal: true },
        notConfiguredRoute(),
      ],
    }
  }
  if (routes.length > 0) {
    servers.http = {
      listen: [`:${config.httpPort}`],
      // Caddy would redirect every host it manages; we do it, with the real port.
      automatic_https: { disable_redirects: true, skip: plain.map(route => route.host) },
      routes: [
        ...plain.map(route => ({ match: [matchFor(route)], handle: [proxyHandler(route)], terminal: true })),
        // A name without a certificate yet gets a notice page (once per host), not a redirect into a failing handshake.
        ...managed.filter(route => route.certificateReady).map(route => ({
          match: [matchForWithoutChallenge(route)],
          handle: [{
            handler: 'static_response',
            status_code: 308,
            headers: { Location: [`https://{http.request.host}${suffix}{http.request.uri}`] },
          }],
        })),
        ...[...new Set(managed.filter(route => !route.certificateReady).map(route => route.host))].map(host => ({
          match: [noticeMatcher(host)],
          handle: [{
            handler: 'static_response',
            status_code: 503,
            headers: {
              'content-type': ['text/html; charset=utf-8'],
              'cache-control': ['no-store'],
              'vary': ['Host'],
            },
            body: noticePage(host, config.httpPort, config.httpsPort),
          }],
        })),
        notConfiguredRoute(),
      ],
    }
  }

  const tlsApp: Record<string, unknown> = {}
  if (input.manual.length > 0)
    tlsApp.certificates = { load_files: input.manual }
  // Subjects are the public names only: a local-only name must keep falling to the
  // engine's own CA, which a catch-all policy would take away from it.
  const policies: Array<Record<string, unknown>> = []
  if (input.acme.subjects.length > 0) {
    const challenge = input.dns01 === undefined ? {} : challengeBlock(input.dns01)
    const dnsSubjects = new Set(input.dns01?.policies.flatMap(policy => policy.subjects) ?? [])
    // One policy per DNS account, plus one for every public name that is not answered
    // by DNS-01 — that last one keeps HTTP-01/TLS-ALPN-01 for the names it still can.
    for (const policy of input.dns01?.policies ?? [])
      policies.push({ subjects: policy.subjects, issuers: acmeIssuers(input.acme, challenge) })
    const rest = input.acme.subjects.filter(subject => !dnsSubjects.has(subject))
    if (rest.length > 0)
      policies.push({ subjects: rest, issuers: acmeIssuers(input.acme) })
  }
  // Everything the engine's own CA signs gets its own policy: a name no policy names falls to Caddy's
  // default automation, which is the public CA.
  const localNames = [...new Set(
    managed.filter(route => route.tls === 'auto' && !isPublicHost(route.host)).map(route => route.host),
  )]
  if (managed.length > 0)
    policies.push({ subjects: [FALLBACK_NAME, ...localNames], issuers: [{ module: 'internal' }] })
  if (policies.length > 0)
    tlsApp.automation = { policies }

  // The internal issuer loads Caddy's `pki` app, which adds its root to this machine's trust store unless
  // told not to. Only a local-only name is worth that; the fallback certificates are untrusted either way.
  const pki = managed.length > 0 && localNames.length === 0
    ? { pki: { certificate_authorities: { local: { install_trust: false } } } }
    : {}

  return {
    admin: adminBlock(admin),
    storage: { module: 'file_system', root: `${engineDir}/data` },
    logging: { logs: { default: { level: 'INFO' } } },
    apps: {
      ...(Object.keys(tlsApp).length === 0 ? {} : { tls: tlsApp }),
      ...pki,
      http: {
        http_port: config.httpPort,
        https_port: config.httpsPort,
        servers,
      },
    },
  }
}
