import type { ProxyUpstreamRoute } from '#src/services/proxy-config'
import { GATE_COOKIE, GATE_HEADERS, GATE_SIGN_IN_PATH, GATE_SIGN_OUT_PATH } from '#src/services/app-gate'
import { visitorPage } from '#src/services/visitor-page'
import { routeHostKey } from '#src/shared/proxy-form'

/** What the engine runs in front of a guarded route, as handlers of its configuration. */

/** Where the engine reaches the panel's `/_gate`, and what it shows there. */
export interface GateEndpoint {
  dial: string
  tls: boolean
  secret: string
}

const PANEL_PREFIX = '/_gate/'

/** Whether an upstream block of a configuration leads to these fixed routes and nothing else of the panel. */
export function isGateUpstream(node: unknown): boolean {
  const uri = (node as { rewrite?: { uri?: unknown } } | null)?.rewrite?.uri
  return typeof uri === 'string' && /^\/_gate\/[a-z-]+$/.test(uri)
}

/** One fixed route of the panel. The visitor's own path and query never reach it. */
function panelHandler(gate: GateEndpoint, route: string, action: string, method?: 'GET'): Record<string, unknown> {
  return {
    handler: 'reverse_proxy',
    upstreams: [{ dial: gate.dial }],
    // The panel's own listener may be self-signed.
    ...(gate.tls ? { transport: { protocol: 'http', tls: { insecure_skip_verify: true } } } : {}),
    rewrite: { ...(method === undefined ? {} : { method }), uri: `${PANEL_PREFIX}${action}` },
    headers: {
      request: {
        set: {
          Host: [gate.dial],
          [GATE_HEADERS.engine]: [gate.secret],
          [GATE_HEADERS.route]: [route],
          [GATE_HEADERS.client]: ['{http.request.remote.host}'],
          [GATE_HEADERS.host]: ['{http.request.host}'],
          [GATE_HEADERS.scheme]: ['{http.request.scheme}'],
        },
      },
    },
  }
}

const REFUSED_PAGE = visitorPage('Not from here', 'This address is not open to your network', '  <p>Its owner allows it from certain networks only.</p>\n  <footer>home-hosted reverse proxy</footer>')

/** What stands before the app: nothing for an open route. It ends the request itself, or lets it on. */
export function guardHandlers({ id, access }: Pick<ProxyUpstreamRoute, 'id' | 'access'>, gate: GateEndpoint | undefined): Array<Record<string, unknown>> {
  if (access === undefined)
    return []
  const refusal = access.signIn === true && gate !== undefined
    ? {
        ...panelHandler(gate, id, 'check', 'GET'),
        // A 2xx lets the request on to the app; any other answer is the visitor's.
        handle_response: [{ match: { status_code: [2] }, routes: [{ handle: [{ handler: 'vars' }] }] }],
      }
    : {
        handler: 'static_response',
        status_code: 403,
        headers: { 'content-type': ['text/html; charset=utf-8'], 'cache-control': ['no-store'] },
        body: REFUSED_PAGE,
      }
  const networks = access.networks ?? []
  return [{
    handler: 'subroute',
    routes: [{
      ...(networks.length === 0 ? {} : { match: [{ not: [{ remote_ip: { ranges: networks } }] }] }),
      handle: [refusal],
    }],
  }]
}

/** The sign-in and sign-out addresses of each hostname with a route that asks for one. They come before every route. */
export function signInRoutes(routes: readonly ProxyUpstreamRoute[], gate: GateEndpoint | undefined): Array<Record<string, unknown>> {
  if (gate === undefined)
    return []
  const guarded = new Map(routes.filter(route => route.access?.signIn === true).map(route => [routeHostKey(route.host), route]))
  return [...guarded].flatMap(([host, { id }]) => ([[GATE_SIGN_IN_PATH, 'sign-in'], [GATE_SIGN_OUT_PATH, 'sign-out']] as const).map(([path, action]) => ({
    match: [{ host: [host], path: [path] }],
    handle: [panelHandler(gate, id, action)],
    terminal: true,
  })))
}

/** A sleeping app's visitor gets the page that starts it. */
export function wakeHandlers({ id }: Pick<ProxyUpstreamRoute, 'id'>, gate: GateEndpoint | undefined): Array<Record<string, unknown>> {
  return gate === undefined ? [{ handler: 'static_response', status_code: 503 }] : [panelHandler(gate, id, 'wake', 'GET')]
}

/**
 * Visits are counted by an access log per hostname, which holds a time and a status and nothing about the
 * visitor. Nothing counts until the app itself is reached: a visitor the guard refuses keeps nothing awake.
 */
export const COUNT_NOTHING = { handle: [{ handler: 'vars', log_skip: true }] }

export function countVisit({ onDemand }: Pick<ProxyUpstreamRoute, 'onDemand'>): Array<Record<string, unknown>> {
  return onDemand === undefined ? [] : [{ handler: 'vars', log_skip: false }]
}

export function visitLoggers(hosts: readonly string[]): Record<string, unknown> {
  return { logs: { skip_unmapped_hosts: true, logger_names: Object.fromEntries(hosts.map((host, index) => [host, [`visits${index}`]])) } }
}

export function visitLogs(hosts: readonly string[], fileOf: (host: string) => string): Record<string, unknown> {
  return Object.fromEntries(hosts.map((host, index) => [`visits${index}`, {
    writer: { output: 'file', filename: fileOf(host), roll_size_mb: 1, roll_keep: 1, roll_gzip: false },
    encoder: { format: 'filter', wrap: { format: 'json' }, fields: Object.fromEntries(['request', 'resp_headers', 'user_id'].map(field => [field, { filter: 'delete' }])) },
    include: [`http.log.access.visits${index}`],
  }]))
}

/** Keeps the visitor's sign-in from every app: an open route on the same hostname gets the cookie too, and could use it. */
export const WITHOUT_GATE_COOKIE = { headers: { request: { replace: { Cookie: [{ search_regexp: `(^|;\\s*)${GATE_COOKIE}=[^;]*`, replace: '' }] } } } }
