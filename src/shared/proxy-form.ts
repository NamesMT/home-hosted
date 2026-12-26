import type { ProxyCertificateView, ProxyConfig, ProxyDnsAccountView, ProxyPatch, ProxyRoute, ProxyRoutePatch } from './contracts'
import { type } from 'arktype'
import { clonePlain } from './clone'
import { proxyRouteSchema } from './contracts'
import { mergeReplacedList, replacedListConflicts } from './patch-diff'
import { isNetwork } from './proxy-validate'

/**
 * The reverse-proxy form, shared by both UIs. No Vue imports (the server may read this file), which
 * is also why the detach is `clonePlain`, never `structuredClone(toRaw(...))`.
 */

export interface CertificateErrors {
  label?: string
  id?: string
  certificate?: string
  privateKey?: string
}

const HOST_PATTERN = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/i

const LOCAL_LISTENER = /^(?:[a-z][a-z0-9+.-]*:\/\/)?(?<authority>[^/?#]+)/i

/** The reserved and homelab TLDs a public CA cannot serve. */
export const LOCAL_TLDS = ['.localhost', '.local', '.internal', '.home.arpa', '.lan', '.home', '.test', '.invalid', '.example']

export interface ListenerDraft {
  enabled: boolean
  httpPort: number
  httpsPort: number
  email: string
  staging: boolean
  /** DNS-01: the panel answers the challenge instead of the engine using ports. */
  dns01: boolean
  /** Nameservers the engine checks the record against, as typed: one per line or comma. */
  resolvers: string
}

/** A fresh object, so editing it never touches live state. */
export function cloneListenerDraft(config: ProxyConfig): ListenerDraft {
  return {
    enabled: config.enabled,
    httpPort: config.httpPort,
    httpsPort: config.httpsPort,
    email: config.email,
    staging: config.staging,
    dns01: config.dns01.enabled,
    resolvers: config.dns01.resolvers.join(', '),
  }
}

export interface ProxyWorkspace {
  id: string
  label: string
  servers: Array<{ id: string }>
}

export const ROUTE_ID_PATTERN = /^[a-z0-9][a-z0-9_-]*$/

/** The route as the page edits it: the config plus a stable key for `v-for`. */
export interface RouteDraft extends ProxyRoute { key: string }

export interface RouteErrors {
  host?: string
  id?: string
  workspace?: string
  server?: string
  url?: string
  path?: string
  networks?: string
  form?: string
}

/** The sentences `validateRouteDraft` returns, as a translation seam; the rules stay shared. */
export interface RouteErrorMessages {
  hostRequired: () => string
  hostInvalid: () => string
  hostDuplicate: (host: string) => string
  pathNeedsSlash: () => string
  pathHasSpace: () => string
  idInvalid: () => string
  idDuplicate: (id: string) => string
  workspaceRequired: () => string
  serverRequired: () => string
  urlInvalid: () => string
  networkInvalid: (networks: string) => string
}

const ENGLISH_ROUTE_ERROR_MESSAGES: RouteErrorMessages = {
  hostRequired: () => 'a hostname is required',
  hostInvalid: () => 'a hostname of letters, digits, dots and dashes, e.g. home.example.com',
  hostDuplicate: host => `"${host}" is already routed for this path`,
  pathNeedsSlash: () => 'a path prefix starts with /',
  pathHasSpace: () => 'a path prefix cannot contain a space',
  idInvalid: () => 'the id must start with a letter or digit, then letters, digits, dash or underscore',
  idDuplicate: id => `route id "${id}" is used twice`,
  workspaceRequired: () => 'pick the workspace that owns the server',
  serverRequired: () => 'pick a server in that workspace',
  urlInvalid: () => 'an upstream like http://10.0.0.5:8080',
  networkInvalid: networks => `${networks} is not an address or a range like 192.168.1.0/24`,
}

/** The route list's words for a target or a retry delay, as a translation seam. */
export interface RouteSummaryLabels {
  controlPanel: () => string
  noUpstream: () => string
  noServerPicked: () => string
  fallbackRetry: () => string
  retryOne: (count: number, unit: 'minute' | 'hour') => string
  retryMany: (count: number, unit: 'minute' | 'hour') => string
}

const ENGLISH_ROUTE_SUMMARY_LABELS: RouteSummaryLabels = {
  controlPanel: () => 'control panel',
  noUpstream: () => 'no upstream',
  noServerPicked: () => 'no server picked',
  fallbackRetry: () => '~8 hours',
  // `minute`/`hour` carry their own plural: English needs `s`, Russian needs three forms.
  retryOne: (count, unit) => `~${count} ${unit}`,
  retryMany: (count, unit) => `~${count} ${unit}s`,
}

export const UNPRIVILEGED_HTTPS_PORT = 4443

export const UNPRIVILEGED_HTTP_PORT = 4480

export function certificateTitle(certificate: Pick<ProxyCertificateView, 'label' | 'id'>): string {
  return certificate.label.trim().length > 0 ? certificate.label : certificate.id
}

let counter = 0

export function firstPublicHost(routes: readonly RouteDraft[]): string | null {
  return routes.find(route => route.tls !== 'off' && isPublicHost(route.host))?.host ?? null
}

export function formatBytes(bytes: number | null): string {
  // Only `null` (or a negative) is unknown: 0 bytes was measured as nothing.
  if (bytes === null || bytes < 0)
    return '—'
  const units = ['B', 'KiB', 'MiB', 'GiB']
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  return `${value.toFixed(unit === 0 ? 0 : 1)} ${units[unit]}`
}

export function isPrivilegedPort(port: number): boolean {
  return port > 0 && port < 1024
}

/** A name an ACME CA could issue for; anything else gets the engine's own CA. */
export function isPublicHost(host: string): boolean {
  const name = host.trim().toLowerCase()
  if (name.length === 0 || name === 'localhost' || !name.includes('.'))
    return false
  if (LOCAL_TLDS.some(tld => name.endsWith(tld)))
    return false
  // Four or more dotted-digit octets is an address, never a name a CA issues for.
  return !/^\d{1,3}(?:\.\d{1,3}){3,}$/.test(name)
}

export function listenerPatch(current: ProxyConfig, draft: ListenerDraft): Partial<ProxyPatch> {
  const patch: Partial<ProxyPatch> = {}
  if (current.enabled !== draft.enabled)
    patch.enabled = draft.enabled
  if (current.httpPort !== draft.httpPort)
    patch.httpPort = draft.httpPort
  if (current.httpsPort !== draft.httpsPort)
    patch.httpsPort = draft.httpsPort
  if (current.email !== draft.email)
    patch.email = draft.email
  if (current.staging !== draft.staging)
    patch.staging = draft.staging
  // Sent only when it changed, so a save never rewrites a group it did not touch.
  const resolvers = parseResolvers(draft.resolvers)
  if (current.dns01.enabled !== draft.dns01 || current.dns01.resolvers.join(',') !== resolvers.join(','))
    patch.dns01 = { enabled: draft.dns01, resolvers }
  return patch
}

export function newRouteDraft(): RouteDraft {
  return {
    key: newRouteKey(),
    id: 'route',
    host: '',
    enabled: true,
    target: 'server',
    workspace: '',
    server: '',
    url: '',
    path: '',
    tls: 'auto',
    dnsAccount: '',
  }
}

export function newRouteKey(): string {
  counter += 1
  return `proxy-route-${counter}`
}

/** A detached copy: `structuredClone(toRaw(...))` throws on Vue proxies inside a rebuilt list. */
export function cloneRoutes(routes: readonly ProxyRoute[]): RouteDraft[] {
  return clonePlain(routes).map(route => ({ ...route, key: newRouteKey() }))
}

/**
 * Matched by route **id**, not row `key`: a state frame re-clones the list with fresh keys while the
 * dialog is open. `edited: null` means the dialog is adding.
 */
export function applyRouteDraft(routes: readonly RouteDraft[], edited: RouteDraft | null, next: RouteDraft): RouteDraft[] {
  if (edited === null)
    return [...routes, next]
  return routes.map(route => (route.id === edited.id ? next : route))
}

/** Nameservers as typed: split on commas or any whitespace, empties dropped. */
export function parseResolvers(value: string): string[] {
  return value.split(/[\s,]+/).filter(entry => entry.length > 0)
}

/**
 * The rule the route form describes; `undefined` for everyone. An unedited one is `filled` itself, so a
 * save does not read its spelling as a change.
 */
export function accessFromForm(signIn: boolean, networks: string, filled?: ProxyRoute['access']): ProxyRoute['access'] {
  // Split as the nameserver box is: commas or whitespace.
  const list = parseResolvers(networks)
  if (!signIn && list.length === 0)
    return undefined
  if (filled !== undefined && (filled.signIn === true) === signIn && (filled.networks ?? []).join() === list.join())
    return filled
  return { ...(signIn ? { signIn } : {}), ...(list.length > 0 ? { networks: list } : {}) }
}

/** The whole patch a save sends, or `null` when nothing changed. */
export function proxyPatch(
  current: ProxyConfig,
  listener: ListenerDraft,
  drafts: readonly RouteDraft[],
  filledRoutes?: readonly ProxyRoute[],
): ProxyPatch | null {
  const patch: ProxyPatch = listenerPatch(current, listener)
  const routes = routesPatch(current.routes, drafts, filledRoutes)
  if (routes !== null)
    patch.routes = routes
  return Object.keys(patch).length === 0 ? null : patch
}

/** A public name served over TLS needs an ACME account address; a local name uses the engine's own CA. */
export function requiresEmail(listener: Pick<ListenerDraft, 'email' | 'staging'>, routes: readonly RouteDraft[]): boolean {
  if (listener.staging || listener.email.trim().length > 0)
    return false
  return routes.some(route => route.tls !== 'off' && isPublicHost(route.host))
}

export function retryInLabel(minutes: number | null, labels: RouteSummaryLabels = ENGLISH_ROUTE_SUMMARY_LABELS): string {
  // An older panel sends no interval; the engine CA's 12 h certs renew at one third left, so ~8 h.
  if (minutes === null)
    return labels.fallbackRetry()
  if (minutes < 60)
    return minutes === 1 ? labels.retryOne(minutes, 'minute') : labels.retryMany(minutes, 'minute')
  const hours = Math.max(1, Math.round(minutes / 60))
  return hours === 1 ? labels.retryOne(hours, 'hour') : labels.retryMany(hours, 'hour')
}

/** What the DNS account picker says beside an account, in the UI's own words. */
export interface DnsAccountWords {
  automatic: string
  noTxt: string
  noCredentials: string
  noZones: string
}

/**
 * The account picker's options. The empty value is the single-account fallback, so a one-account setup
 * needs no per-route choice; an account that cannot answer a challenge is still listed, marked, so a
 * person sees why it is not a candidate.
 */
export function dnsAccountOptions(accounts: readonly ProxyDnsAccountView[], words: DnsAccountWords): Array<{ value: string, label: string }> {
  return [{ value: '', label: words.automatic }, ...accounts.map((account) => {
    const name = account.label.length > 0 ? account.label : account.account
    const marks: string[] = []
    if (!account.writesTxt)
      marks.push(words.noTxt)
    else if (!account.hasCredentials)
      marks.push(words.noCredentials)
    // "Automatic" only uses an account for names inside its zones. An older panel sends no `zones`.
    else if (account.zones?.length === 0)
      marks.push(words.noZones)
    // The zones themselves, when there are few enough to read.
    const zones = account.zones ?? []
    const zoneNote = zones.length === 0 || zones.length > 3 ? '' : ` — ${zones.join(', ')}`
    return {
      value: `${account.workspace}/${account.account}`,
      label: `${name} · ${account.provider} · ${account.workspace}${zoneNote}${marks.length > 0 ? ` (${marks.join(', ')})` : ''}`,
    }
  })]
}

/** Who a route's certificate comes from: nobody, the uploaded pair, the public CA or the engine's own. */
export function routeTlsSource(route: Pick<ProxyRoute, 'tls' | 'host'>): 'plain' | 'uploaded' | 'public' | 'local' {
  if (route.tls === 'off')
    return 'plain'
  if (route.tls === 'manual')
    return 'uploaded'
  return isPublicHost(route.host) ? 'public' : 'local'
}

/** Where a route answers: TLS off means the plain port, and a standard port stays out of the URL. */
export function routeUrl(route: Pick<ProxyRoute, 'host' | 'path' | 'tls'>, httpPort: number, httpsPort: number): string | null {
  const host = route.host.trim()
  if (host.length === 0)
    return null
  const plain = route.tls === 'off'
  const port = plain ? httpPort : httpsPort
  const standard = plain ? 80 : 443
  const path = canonicalRoutePath(route.path)
  return `${plain ? 'http' : 'https'}://${host}${port === standard ? '' : `:${port}`}${path}`
}

export function routesEqual(current: readonly ProxyRoute[], drafts: readonly RouteDraft[]): boolean {
  if (current.length !== drafts.length)
    return false
  return current.every((route, index) => sameWire(route, drafts[index]!))
}

/**
 * The route table to send, or `null` when unchanged. With `filled` (the table the form was filled
 * with) it is a three-way merge, so a route another client added meanwhile survives.
 */
export function routesPatch(
  current: readonly ProxyRoute[],
  drafts: readonly RouteDraft[],
  filled?: readonly ProxyRoute[],
): ProxyRoutePatch[] | null {
  if (filled === undefined)
    return routesEqual(current, drafts) ? null : openedRoutes(current, toProxyRoutes(drafts))
  const merged = mergeReplacedList({
    filled: filled.map(toRouteWire),
    draft: toProxyRoutes(drafts),
    live: current.map(toRouteWire),
    key: route => route.id,
  })
  return merged === null ? null : openedRoutes(filled, merged)
}

/**
 * The route a sent one was: by id, else by host and path, else the one with its target that is no longer
 * sent, since a dialog may name a route after its hostname.
 */
export function routeBefore<T extends ProxyRoute>(before: readonly T[], sent: readonly Pick<ProxyRoutePatch, 'id' | 'host' | 'path' | 'target' | 'workspace' | 'server' | 'url'>[], route: typeof sent[number]): T | undefined {
  const keyOf = ({ host, path }: typeof route): string => routeKey({ host, path: path ?? '' })
  const targetOf = ({ target, workspace, server, url }: typeof route): string => JSON.stringify([target ?? 'server', workspace ?? '', server ?? '', url ?? ''])
  return before.find(entry => entry.id === route.id)
    ?? before.find(entry => keyOf(entry) === keyOf(route))
    ?? before.find(entry => targetOf(entry) === targetOf(route) && !sent.some(other => other.id === entry.id || keyOf(other) === keyOf(entry)))
}

/** The panel keeps a rule it is not told about, so one this form took away is said. Judged against what the form showed. */
function openedRoutes(shown: readonly ProxyRoute[], sent: ProxyRoutePatch[]): ProxyRoutePatch[] {
  return sent.map((route) => {
    if (route.access !== undefined)
      return route
    return routeBefore(shown, sent, route)?.access === undefined ? route : { ...route, access: null }
  })
}

/** Routes both this form and another client changed: a merge cannot keep both edits, so the save refuses. */
export function routeConflicts(
  current: readonly ProxyRoute[],
  drafts: readonly RouteDraft[],
  filled?: readonly ProxyRoute[],
): string[] {
  if (filled === undefined)
    return []
  return replacedListConflicts({
    filled: filled.map(toRouteWire),
    draft: toProxyRoutes(drafts),
    live: current.map(toRouteWire),
    key: route => route.id,
  })
}

function sameWire(a: ProxyRoute, b: ProxyRoute): boolean {
  return JSON.stringify(toRouteWire(a)) === JSON.stringify(toRouteWire(b))
}

export function slugifyCertificateId(label: string): string {
  return slugifyId(label, 'certificate')
}

export function slugifyId(value: string, fallback: string): string {
  const slug = value.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '')
  if (slug.length === 0)
    return fallback
  return /^[a-z0-9]/.test(slug) ? slug : `r-${slug}`
}

export function slugifyRouteId(host: string): string {
  return slugifyId(host, 'route')
}

export function targetSummary(route: ProxyRoute, workspaces: readonly ProxyWorkspace[], labels: RouteSummaryLabels = ENGLISH_ROUTE_SUMMARY_LABELS): string {
  if (route.target === 'panel')
    return labels.controlPanel()
  if (route.target === 'external')
    return route.url.trim().length > 0 ? route.url.trim() : labels.noUpstream()
  if (route.workspace.length === 0 || route.server.length === 0)
    return labels.noServerPicked()
  const workspace = workspaces.find(entry => entry.id === route.workspace)
  return `${workspace?.label ?? route.workspace} / ${route.server}`
}

export function toProxyRoutes(drafts: readonly RouteDraft[]): ProxyRoutePatch[] {
  return drafts.map(toRouteWire)
}

/** A row key is a UI detail, and the schema rejects undeclared keys. */
function toRouteWire(route: ProxyRoute): ProxyRoutePatch {
  return {
    id: route.id,
    host: route.host,
    enabled: route.enabled,
    target: route.target,
    workspace: route.workspace,
    server: route.server,
    url: route.url,
    path: route.path,
    tls: route.tls,
    dnsAccount: route.dnsAccount,
    // Sent only when set: a route that never opted out stays without the key.
    ...(route.upstreamSkipVerify === undefined ? {} : { upstreamSkipVerify: route.upstreamSkipVerify }),
    ...(route.access === undefined ? {} : { access: route.access }),
  }
}

export function uniqueCertificateId(base: string, taken: readonly string[]): string {
  return uniqueId(base, taken)
}

/** An id no other entry uses: the panel refuses duplicates outright. */
export function uniqueId(base: string, taken: readonly string[]): string {
  const used = new Set(taken)
  if (!used.has(base))
    return base
  let index = 2
  while (used.has(`${base}-${index}`))
    index += 1
  return `${base}-${index}`
}

export function uniqueRouteId(base: string, taken: readonly string[]): string {
  return uniqueId(base, taken)
}

export function usesFallbackPorts(config: Pick<ProxyConfig, 'httpPort' | 'httpsPort'>): boolean {
  return config.httpPort === UNPRIVILEGED_HTTP_PORT && config.httpsPort === UNPRIVILEGED_HTTPS_PORT
}

export function validateRouteDraft(draft: RouteDraft, options: { others: readonly RouteDraft[], workspaces: readonly ProxyWorkspace[], messages?: Partial<RouteErrorMessages> }): RouteErrors {
  const messages = { ...ENGLISH_ROUTE_ERROR_MESSAGES, ...options.messages }
  const errors: RouteErrors = {}
  const host = draft.host.trim()

  if (host.length === 0)
    errors.host = messages.hostRequired()
  else if (!HOST_PATTERN.test(host))
    errors.host = messages.hostInvalid()
  // `/app`, `/app/` and `/App` render overlapping matchers, so one would shadow the other.
  else if (options.others.some(other => routeKey(other) === routeKey(draft)))
    errors.host = messages.hostDuplicate(host)

  if (draft.path.length > 0 && !draft.path.startsWith('/'))
    errors.path = messages.pathNeedsSlash()
  else if (/\s/.test(draft.path))
    errors.path = messages.pathHasSpace()

  if (!ROUTE_ID_PATTERN.test(draft.id))
    errors.id = messages.idInvalid()
  else if (options.others.some(other => other.id === draft.id))
    errors.id = messages.idDuplicate(draft.id)

  if (draft.target === 'server') {
    const workspace = options.workspaces.find(entry => entry.id === draft.workspace)
    if (draft.workspace.length === 0 || workspace === undefined)
      errors.workspace = messages.workspaceRequired()
    else if (draft.server.length === 0 || !workspace.servers.some(entry => entry.id === draft.server))
      errors.server = messages.serverRequired()
  }

  if (draft.target === 'external' && parseUpstream(draft.url) === null)
    errors.url = messages.urlInvalid()

  const wrong = draft.access?.networks?.filter(network => !isNetwork(network)) ?? []
  if (wrong.length > 0)
    errors.networks = messages.networkInvalid(wrong.map(network => `"${network.slice(0, 60)}"`).join(', '))

  // The schema is the last word on anything the field checks cannot see.
  const parsed = proxyRouteSchema({ ...toRouteWire(draft), host })
  if (parsed instanceof type.errors && Object.keys(errors).length === 0)
    errors.form = parsed.summary

  return errors
}

/** An upstream the engine can dial: what the server renders, the exposure rule judges and the form accepts. */
export interface UpstreamTarget {
  /** The hostname as `new URL` normalizes it: lower-case, IPv6 in brackets, `127.1` spelled out. */
  host: string
  port: number
  /** `host:port`, the engine's dial address. */
  dial: string
  /** The upstream speaks TLS. */
  tls: boolean
}

/**
 * `host:port`, `http://host[:port]` or `https://host[:port]`. Anything the engine cannot honour — a
 * path, query, fragment, credentials, another scheme — is refused rather than truncated.
 */
export function upstreamTarget(value: string): UpstreamTarget | null {
  const trimmed = value.trim()
  if (trimmed.length === 0 || /\s/.test(trimmed))
    return null
  const explicit = /^([a-z][a-z0-9+.-]*):\/\//i.exec(trimmed)
  if (explicit !== null && !/^https?$/i.test(explicit[1]!))
    return null
  const withScheme = explicit === null ? `http://${trimmed}` : trimmed
  // An empty port (`host:`) is not one the panel could use, and `new URL` would quietly drop it.
  const authority = LOCAL_LISTENER.exec(withScheme)?.groups?.authority ?? ''
  if (authority.length === 0 || authority.endsWith(':') || authority.includes('@'))
    return null
  let url: URL
  try {
    url = new URL(withScheme)
  }
  catch {
    return null
  }
  if ((url.pathname !== '' && url.pathname !== '/') || url.search.length > 0 || url.hash.length > 0 || url.hostname.length === 0)
    return null
  const tls = url.protocol === 'https:'
  // `new URL` normalizes a default port away; the scheme's own default is a port all the same.
  const port = url.port.length > 0 ? Number(url.port) : tls ? 443 : 80
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    return null
  // The DNS bound the route hostname gets: 253 octets per name, 63 per label.
  const name = url.hostname.startsWith('[') ? url.hostname.slice(1, -1) : url.hostname
  if (name.length === 0 || name.length > 253 || name.split('.').some(label => label.length > 63))
    return null
  return { host: url.hostname, port, dial: `${url.hostname}:${port}`, tls }
}

/** Host and port with the scheme's default filled in: `http://10.0.0.5:80` and `http://10.0.0.5` are one. */
export function parseUpstream(value: string): { host: string, port: string } | null {
  const target = upstreamTarget(value)
  return target === null ? null : { host: target.host, port: String(target.port) }
}

/** A route's hostname as the engine matches it: case-insensitive, no trailing dot. */
export function routeHostKey(host: string): string {
  return host.trim().toLowerCase().replace(/\.$/, '')
}

/** `''` for the whole host, otherwise a leading slash and no trailing one. */
export function canonicalRoutePath(path: string): string {
  const trimmed = path.trim().replace(/\/+$/, '')
  if (trimmed.length === 0)
    return ''
  return trimmed.startsWith('/') ? trimmed : `/${trimmed}`
}

/** Caddy's host and path matchers are case-insensitive, so `/App` shadows `/app`. */
export function routeKey(route: Pick<ProxyRoute, 'host' | 'path'>): string {
  return `${routeHostKey(route.host)}${canonicalRoutePath(route.path).toLowerCase()}`
}
