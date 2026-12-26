import type { ControlEndpoint } from '#src/services/control-server'
import type { ProxyUpstreamRoute } from '#src/services/proxy-config'
import type { ProxyCertificateState, ProxyRoute, ProxyRouteStatus } from '#src/shared/contracts'
import { dialHost } from '#src/helpers/bind'
import { dialsPanel } from '#src/services/exposure'
import { isGateUpstream } from '#src/services/proxy-gate'
import { canonicalRoutePath, routeHostKey, routeKey, upstreamTarget } from '#src/shared/proxy-form'
import { isNetwork } from '#src/shared/proxy-validate'

/** What each route of the table dials right now, and which of them the engine is given. */

export interface ResolvedRoute {
  route: ProxyRoute
  status: ProxyRouteStatus
  upstream: string | null
  /** The upstream speaks TLS, so the engine must not dial it in cleartext. */
  upstreamTls: boolean
  /** Its certificate is not verified — the panel's own listener, or the route's opt-in. */
  skipVerify?: boolean
  message: string | null
  /** Its server has `onDemand`: visits are counted, and `asleep` says the next one has to start it. */
  onDemand?: { asleep: boolean }
}

/** What a route is resolved against, read live. */
export interface RouteSources {
  control: () => ControlEndpoint
  /** `null`: the pair is unknown; a null `url`: it exists but is not up. */
  resolveServer: (workspaceId: string, serverId: string) => { url: string | null, message: string | null, onDemand?: { asleep: boolean } } | null
  /** Whether a usable uploaded pair covers the name. */
  hasUploadedPair: (host: string) => boolean
  certificateFor: (route: ProxyRoute) => { state: ProxyCertificateState, message: string | null }
}

export function resolveRoutes(table: readonly ProxyRoute[], sources: RouteSources): ResolvedRoute[] {
  const seen = new Map<string, string>()
  return table.map((route): ResolvedRoute => {
    // `/app`, `/app/` and `/App` render overlapping matchers, so they are the same route here.
    const key = routeKey(route)
    const clash = seen.get(key)
    if (clash !== undefined)
      return { route, status: 'error', upstream: null, upstreamTls: false, message: `"${route.host}" is routed twice (${clash} and ${route.id})` }
    seen.set(key, route.id)

    if (!route.enabled)
      return { route, status: 'disabled', upstream: null, upstreamTls: false, message: null }

    // `manual` means the uploaded pair and nothing else: without one the engine
    // would quietly obtain its own certificate for a name the user marked manual.
    if (route.tls === 'manual' && !sources.hasUploadedPair(route.host)) {
      const reason = sources.certificateFor(route).message ?? `no uploaded certificate covers ${route.host}`
      return { route, status: 'error', upstream: null, upstreamTls: false, message: `"${route.id}" ${reason}` }
    }

    const wrong = route.access?.networks?.find(network => !isNetwork(network))
    if (wrong !== undefined)
      return { route, status: 'error', upstream: null, upstreamTls: false, message: `"${route.id}" is limited to "${wrong}", which is not an address or a range` }

    // Nothing could ask who the visitor is, and an unasked question must not open the app.
    if (route.access?.signIn === true && !sources.control().port)
      return { route, status: 'no-upstream', upstream: null, upstreamTls: false, message: 'the control panel, which signs visitors in, is not listening' }

    if (route.target === 'external') {
      const parsed = upstreamTarget(route.url)
      if (parsed === null)
        return { route, status: 'error', upstream: null, upstreamTls: false, message: `"${route.id}" needs an upstream like http://10.0.0.5:8080` }
      return { route, status: 'ok', upstream: parsed.dial, upstreamTls: parsed.tls, skipVerify: route.upstreamSkipVerify, message: null }
    }

    if (route.target === 'panel') {
      const endpoint = sources.control()
      if (!endpoint.port)
        return { route, status: 'no-upstream', upstream: null, upstreamTls: false, message: 'the control panel is not listening' }
      return { route, status: 'ok', upstream: `${dialHost(endpoint.bindHost)}:${endpoint.port}`, upstreamTls: endpoint.protocol === 'https', skipVerify: true, message: null }
    }

    if (route.workspace.length === 0 || route.server.length === 0)
      return { route, status: 'error', upstream: null, upstreamTls: false, message: `"${route.id}" needs a workspace and a server` }

    const resolved = sources.resolveServer(route.workspace, route.server)
    if (resolved === null)
      return { route, status: 'error', upstream: null, upstreamTls: false, message: `"${route.id}" points at ${route.workspace}/${route.server}, which does not exist` }
    if (resolved.url === null)
      return { route, status: 'no-upstream', upstream: null, upstreamTls: false, message: resolved.message ?? `${route.workspace}/${route.server} is not running`, ...(resolved.onDemand !== undefined && sources.control().port ? { onDemand: resolved.onDemand } : {}) }
    return { route, status: 'ok', upstream: resolved.url.replace(/^https?:\/\//, ''), upstreamTls: resolved.url.startsWith('https://'), skipVerify: route.upstreamSkipVerify, message: null, ...(resolved.onDemand === undefined ? {} : { onDemand: resolved.onDemand }) }
  })
}

export function engineRoutes(resolved: readonly ResolvedRoute[], certificateFor: RouteSources['certificateFor']): ProxyUpstreamRoute[] {
  return resolved
    .filter(entry => (entry.status === 'ok' && entry.upstream !== null) || entry.onDemand?.asleep === true)
    .map((entry) => {
      const certificate = certificateFor(entry.route)
      return {
        id: entry.route.id,
        host: routeHostKey(entry.route.host),
        path: canonicalRoutePath(entry.route.path),
        dial: entry.upstream ?? '',
        upstreamTls: entry.upstreamTls,
        upstreamSkipVerify: entry.skipVerify === true,
        tls: entry.route.tls,
        // A name whose certificate is not there yet gets a rendered page on the
        // cleartext side instead of a redirect into a handshake that cannot finish.
        certificateReady: certificate.state === 'issued' || certificate.state === 'local' || certificate.state === 'uploaded',
        ...(entry.onDemand === undefined ? {} : { onDemand: entry.onDemand }),
        ...(entry.route.access === undefined ? {} : { access: entry.route.access }),
      }
    })
}

/** Every route that would hand the engine the panel itself: `target: "panel"`, or an upstream on its listener. */
export function panelServingRouteIds(routes: readonly ProxyRoute[], panelPorts: number[]): Set<string> {
  return new Set(routes
    .filter(route => route.target === 'panel' || (route.target === 'external' && dialsPanel(route.url, panelPorts)))
    .map(route => route.id))
}

/** Every upstream an engine configuration dials, with the names it is served at. */
export function documentUpstreams(document: unknown): Array<{ dial: string, hosts: string[] }> {
  const found: Array<{ dial: string, hosts: string[] }> = []
  const walk = (node: unknown, hosts: string[]): void => {
    if (Array.isArray(node)) {
      for (const entry of node) walk(entry, hosts)
      return
    }
    if (typeof node !== 'object' || node === null)
      return
    const { match, upstreams } = node as { match?: unknown, upstreams?: unknown }
    const own = Array.isArray(match) ? match.flatMap(entry => (entry as { host?: string[] } | null)?.host ?? []) : []
    const names = own.length > 0 ? own : hosts
    if (Array.isArray(upstreams)) {
      // It leads to a few fixed routes for the engine, not to the panel.
      const served = isGateUpstream(node) ? [] : upstreams
      for (const upstream of served as Array<{ dial?: unknown } | null>) {
        if (typeof upstream?.dial === 'string')
          found.push({ dial: upstream.dial, hosts: names })
      }
    }
    for (const value of Object.values(node)) walk(value, names)
  }
  walk(document, [])
  return found
}
