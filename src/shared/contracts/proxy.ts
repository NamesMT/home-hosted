/** The reverse proxy: routes, certificates, engine state, and the config and patch shapes. */
import { type } from 'arktype'
import { lazy } from '#src/shared/lazy'

/** One engine ships today; the field keeps a config valid if a second one lands. */
const proxyEngineSchema = lazy(() => type.enumerated('caddy'))

/** What a route forwards to: a supervised entry, the panel itself, or a literal upstream. */
const proxyTargetSchema = lazy(() => type.enumerated('server', 'panel', 'external'))
export type ProxyTarget = typeof proxyTargetSchema.infer

/** `auto` lets the engine decide: a public name gets ACME, a local one its own CA. */
const proxyTlsModeSchema = lazy(() => type.enumerated('auto', 'off', 'manual'))
export type ProxyTlsMode = typeof proxyTlsModeSchema.infer

/**
 * Who may open a route: whoever comes from one of `networks`, and with `signIn` whoever signs in with a
 * panel account that holds `apps`. At least one of the two.
 */
export const proxyRouteAccessSchema = lazy(() => type({
  'signIn?': 'boolean',
  /** Addresses and CIDR ranges. */
  'networks?': 'string[]',
}).onUndeclaredKey('reject'))
export type ProxyRouteAccess = typeof proxyRouteAccessSchema.infer

/** One public hostname and where it goes; routes are panel-wide, so a server target names its workspace too. */
export const proxyRouteSchema = lazy(() => type({
  'id': '/^[a-z0-9][a-z0-9_-]*$/',
  'host': '/^[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?(?:\\.[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?)*$/',
  'enabled': 'boolean = true',
  'target': proxyTargetSchema.default(() => 'server' as const),
  /** `target: "server"` — an id is only unique inside its workspace. */
  'workspace': 'string = ""',
  'server': 'string = ""',
  /** `target: "external"` — a literal upstream such as `http://10.0.0.5:8080`. */
  'url': 'string = ""',
  /** Optional path prefix; empty serves the whole host. */
  'path': 'string = ""',
  'tls': proxyTlsModeSchema.default(() => 'auto' as const),
  /** `<workspace>/<account>` answering DNS-01 for this host; empty picks the workspace's only TXT-capable account. */
  'dnsAccount': 'string = ""',
  /** Skip verifying an `https://` upstream's certificate; no default, so an untouched config is not rewritten. */
  'upstreamSkipVerify?': 'boolean',
  /** Absent: open to everyone who reaches it. */
  'access?': proxyRouteAccessSchema,
}).onUndeclaredKey('reject'))
export type ProxyRoute = typeof proxyRouteSchema.infer

/** Names an uploaded PEM pair; the pair itself lives on disk (0600). */
export const proxyCertificateSchema = lazy(() => type({
  id: '/^[a-z0-9][a-z0-9_-]*$/',
  label: 'string = ""',
}).onUndeclaredKey('reject'))

/** `fallback` is a public name the CA would not issue for, so the engine serves its own CA. */
const proxyCertificateStateSchema = lazy(() => type.enumerated('off', 'local', 'uploaded', 'issued', 'pending', 'failed', 'fallback'))
export type ProxyCertificateState = typeof proxyCertificateStateSchema.infer

/** DNS-01, answered by the panel over ACMEProxy so the engine never holds DNS credentials. */
const proxyDns01Schema = lazy(() => type({
  enabled: 'boolean = false',
  /** Nameservers Caddy checks the TXT record against; empty uses its own defaults. */
  resolvers: type('string[]').default(() => []),
}).onUndeclaredKey('reject'))

export const proxyConfigSchema = lazy(() => type({
  enabled: 'boolean = false',
  engine: proxyEngineSchema.default(() => 'caddy' as const),
  /** Cleartext side: ACME HTTP-01 challenges and the redirect to HTTPS. */
  httpPort: '1 <= number.integer <= 65535 = 80',
  httpsPort: '1 <= number.integer <= 65535 = 443',
  /** ACME account address; a public certificate needs one. */
  email: 'string = ""',
  /** The ACME staging endpoint: untrusted certificates, no rate-limit burn. */
  staging: 'boolean = false',
  dns01: proxyDns01Schema.default(() => ({})),
  /** PEM pairs a route with `tls: "manual"` may serve; the engine picks by SNI. */
  certificates: proxyCertificateSchema.array().default(() => []),
  routes: proxyRouteSchema.array().default(() => []),
}).onUndeclaredKey('reject'))
export type ProxyConfig = typeof proxyConfigSchema.infer

const proxyEngineSourceSchema = lazy(() => type.enumerated('downloaded', 'custom'))

export const proxyEngineStatusSchema = lazy(() => type({
  id: proxyEngineSchema,
  installed: 'boolean',
  /** The version the binary reports; `null` until it has been probed. */
  version: 'string | null',
  source: proxyEngineSourceSchema.or(type('null')),
  path: 'string | null',
  bytes: 'number | null',
  error: 'string | null',
}))
export type ProxyEngineStatus = typeof proxyEngineStatusSchema.infer

const proxyEngineInfoSchema = lazy(() => type({
  id: proxyEngineSchema,
  label: 'string',
  docsUrl: 'string',
  releaseUrl: 'string',
  acme: 'boolean',
  internalCa: 'boolean',
  dns01: 'boolean',
  tcp: 'boolean',
}))
export type ProxyEngineInfo = typeof proxyEngineInfoSchema.infer

const proxyRouteStatusSchema = lazy(() => type.enumerated('ok', 'disabled', 'no-upstream', 'error'))
export type ProxyRouteStatus = typeof proxyRouteStatusSchema.infer

export const proxyRouteViewSchema = lazy(() => type({
  'route': proxyRouteSchema,
  'status': proxyRouteStatusSchema,
  'upstream': 'string | null',
  'message': 'string | null',
  /** Where this hostname's certificate stands. Optional: an older panel omits it. */
  'certificate?': type({
    'state': proxyCertificateStateSchema,
    'message': 'string | null',
    /** For `fallback`: minutes until the engine retries the CA by itself. */
    'retryInMinutes?': 'number',
  }),
}).onDeepUndeclaredKey('ignore'))
export type ProxyRouteView = typeof proxyRouteViewSchema.infer

const proxyRunStateSchema = lazy(() => type.enumerated('off', 'stopped', 'starting', 'running', 'error', 'unsupported'))
export type ProxyRunState = typeof proxyRunStateSchema.infer

export const proxyStatusSchema = lazy(() => type({
  state: proxyRunStateSchema,
  pid: 'number | null',
  urls: type('string[]'),
  /** Days until the soonest publicly-issued certificate expires; `null` when none. */
  certExpiryDays: 'number | null',
  since: 'number | null',
  lastError: 'string | null',
}))
export type ProxyStatus = typeof proxyStatusSchema.infer

const proxyCertificateViewSchema = lazy(() => type({
  id: 'string',
  label: 'string',
  present: 'boolean',
  /** The engine would serve this pair for at least one manual route. */
  used: 'boolean',
  subject: 'string | null',
  issuer: 'string | null',
  validTo: 'string | null',
  daysRemaining: 'number | null',
  hosts: type('string[]'),
  error: 'string | null',
}))
export type ProxyCertificateView = typeof proxyCertificateViewSchema.infer

/** A DNS account a route may name, flattened across workspaces. */
const proxyDnsAccountViewSchema = lazy(() => type({
  'workspace': 'string',
  'account': 'string',
  'provider': 'string',
  'label': 'string',
  /** The credentials can write a TXT record, so this account can answer a challenge. */
  'writesTxt': 'boolean',
  'hasCredentials': 'boolean',
  /** Zones the account is known to hold; "automatic" uses it only for names inside one. */
  'zones?': 'string[]',
}))
export type ProxyDnsAccountView = typeof proxyDnsAccountViewSchema.infer

/** `GET /api/proxy`: the policy, the engine, the live state and the resolved routes. */
export const proxyViewSchema = lazy(() => type({
  'config': proxyConfigSchema,
  'engine': proxyEngineStatusSchema,
  'engines': proxyEngineInfoSchema.array(),
  'status': proxyStatusSchema,
  'routes': proxyRouteViewSchema.array(),
  'certificates': proxyCertificateViewSchema.array(),
  /** Every DNS account a route may name. Optional: an older panel omits it. */
  'dnsAccounts?': proxyDnsAccountViewSchema.array(),
  /** On a write's answer only: the change was saved, but the engine did not apply it, and this says why. */
  'applyError?': 'string',
}).onDeepUndeclaredKey('ignore'))
export type ProxyView = typeof proxyViewSchema.infer

/** A route as a patch sends it: every field but `id`/`host` optional. */
function proxyRouteFieldsPatch() {
  return {
    'enabled': 'boolean?',
    'target?': proxyTargetSchema,
    'workspace': 'string?',
    'server': 'string?',
    'url': 'string?',
    'path': 'string?',
    'tls?': proxyTlsModeSchema,
    'dnsAccount': 'string?',
    'upstreamSkipVerify': 'boolean?',
    /** Left out, a stored one stays; only `null` opens the route. */
    'access?': proxyRouteAccessSchema.or('null'),
  } as const
}

export const proxyRoutePatchSchema = lazy(() => type({
  id: 'string',
  host: 'string',
  ...proxyRouteFieldsPatch(),
}).onUndeclaredKey('reject'))
export type ProxyRoutePatch = typeof proxyRoutePatchSchema.infer

/** `PATCH /api/proxy/routes/:id`. */
export const proxyRouteChangeSchema = lazy(() => type({
  host: 'string?',
  ...proxyRouteFieldsPatch(),
}).onUndeclaredKey('reject'))

/** No defaults; `routes` and `certificates` are replaced whole, since a merge cannot remove one. */
export const proxyPatchSchema = lazy(() => type({
  enabled: 'boolean?',
  engine: proxyEngineSchema.optional(),
  httpPort: '1 <= number.integer <= 65535?',
  httpsPort: '1 <= number.integer <= 65535?',
  email: 'string?',
  staging: 'boolean?',
  /** Merged key by key; an explicit `null` clears a key. */
  dns01: type({
    enabled: 'boolean | null?',
    resolvers: 'string[] | null?',
  }).onUndeclaredKey('reject').optional(),
  certificates: proxyCertificateSchema.array().optional(),
  routes: proxyRoutePatchSchema.array().optional(),
}).onUndeclaredKey('reject'))
export type ProxyPatch = typeof proxyPatchSchema.infer

/** `PUT /api/proxy/certificates/:id`: the pair itself, plus what to call it. */
export const proxyCertificateUploadSchema = lazy(() => type({
  label: 'string = ""',
  certificate: 'string >= 1',
  privateKey: 'string >= 1',
}).onUndeclaredKey('reject'))

/** `POST /api/proxy/engine`: which release to install; empty means the current one. */
export const proxyEngineInstallSchema = lazy(() => type({
  version: 'string = ""',
}).onUndeclaredKey('reject'))
