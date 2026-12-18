import type { Context, Next } from 'hono'
import type { ApiTokenScope } from '#src/config/secrets'
import type { AuthIdentity } from '#src/services/auth'
import { DetailedError } from '@namesmt/utils'
import { PUBLIC_API_PATHS } from '#src/middleware/auth'
import { grantAllowsServer, serverGrantMessage } from '#src/shared/credential-grant'

/**
 * What an API token needs for each route, declared once and never inside a handler. Scopes are
 * cumulative: `admin` implies the rest; `config`/`lifecycle` imply `read` and `logs`.
 */
export interface TokenScopeRule {
  scope: ApiTokenScope
  /**
   * `true`: limited by `?workspace=`. `'path'`: the workspace is the subject, named in the URL.
   * `'all'`: the route spans every workspace, so a limited account is refused outright.
   */
  workspaceScoped: boolean | 'path' | 'all'
  /**
   * The id of the server this route acts on, when a credential's `servers` narrowing applies to it.
   * Only start, stop and restart: the three a person grants so an agent may bounce one gateway.
   */
  serverScoped?: boolean
  /** Beyond `scope`, the route also needs `logs`: what a server prints is not its state. */
  logs?: boolean
}

/** Every `/api` route, by `"METHOD /pattern"`. A test walks the spec and fails on any missing here. */
const RULES: Record<string, TokenScopeRule> = {
  // ── Reads: the whole snapshot, the live feed, logs, metrics ────────────────────────────────────
  'GET /api/state': { scope: 'read', workspaceScoped: false },
  'GET /api/meta': { scope: 'read', workspaceScoped: false },
  'GET /api/events': { scope: 'read', workspaceScoped: false },
  'GET /api/metrics': { scope: 'read', workspaceScoped: false },
  'GET /api/logs': { scope: 'read', workspaceScoped: true, logs: true },
  'GET /api/logs/:id': { scope: 'read', workspaceScoped: true, logs: true },
  'GET /api/logs/:id/download': { scope: 'read', workspaceScoped: true, logs: true },
  'GET /api/servers': { scope: 'read', workspaceScoped: true },
  'GET /api/servers/:id': { scope: 'read', workspaceScoped: true },
  'GET /api/servers/:id/logs': { scope: 'read', workspaceScoped: true, logs: true },
  'GET /api/servers/:id/stream': { scope: 'read', workspaceScoped: true },
  'GET /api/workspaces': { scope: 'read', workspaceScoped: false },
  'GET /api/settings': { scope: 'read', workspaceScoped: false },
  'GET /api/settings/workspace': { scope: 'read', workspaceScoped: true },
  'GET /api/ddns': { scope: 'read', workspaceScoped: true },
  'GET /api/proxy': { scope: 'read', workspaceScoped: false },
  'GET /api/backups': { scope: 'read', workspaceScoped: 'all' },
  // `config`, not `read`: the archive holds every workspace's secrets in the clear.
  'GET /api/backups/:name/download': { scope: 'config', workspaceScoped: 'all' },
  'GET /api/host/temperature': { scope: 'read', workspaceScoped: false },
  'GET /api/auth/session': { scope: 'read', workspaceScoped: false },
  // MCP: each tool call re-enters the API as the caller, and that route's own rule applies there.
  'POST /api/mcp': { scope: 'read', workspaceScoped: false },
  'GET /api/mcp': { scope: 'read', workspaceScoped: false },
  'DELETE /api/mcp': { scope: 'read', workspaceScoped: false },
  // Public routes: listed so the spec walk sees a declaration, skipped by the guard.
  'POST /api/auth/login': { scope: 'read', workspaceScoped: false },
  'POST /api/auth/logout': { scope: 'read', workspaceScoped: false },

  // ── Lifecycle: start, stop, restart, free a port, forget logs ──────────────────────────────────
  'POST /api/servers/:id/start': { scope: 'lifecycle', workspaceScoped: true, serverScoped: true },
  'POST /api/servers/:id/stop': { scope: 'lifecycle', workspaceScoped: true, serverScoped: true },
  'POST /api/servers/:id/restart': { scope: 'lifecycle', workspaceScoped: true, serverScoped: true },
  'POST /api/servers/:id/free-port': { scope: 'lifecycle', workspaceScoped: true },
  'POST /api/servers/:id/deploy': { scope: 'lifecycle', workspaceScoped: true },
  'GET /api/jobs': { scope: 'read', workspaceScoped: true },
  'POST /api/jobs': { scope: 'config', workspaceScoped: true },
  'GET /api/jobs/:id': { scope: 'read', workspaceScoped: true },
  'PATCH /api/jobs/:id': { scope: 'config', workspaceScoped: true },
  'DELETE /api/jobs/:id': { scope: 'config', workspaceScoped: true },
  'PUT /api/jobs/:id/secrets': { scope: 'config', workspaceScoped: true },
  'POST /api/jobs/:id/run': { scope: 'lifecycle', workspaceScoped: true },
  'POST /api/jobs/:id/stop': { scope: 'lifecycle', workspaceScoped: true },
  'GET /api/jobs/:id/log': { scope: 'read', workspaceScoped: true, logs: true },
  'GET /api/jobs/:id/runs': { scope: 'read', workspaceScoped: true },
  'GET /api/jobs/:id/runs/:runId': { scope: 'read', workspaceScoped: true },
  'POST /api/servers/:id/clear-logs': { scope: 'lifecycle', workspaceScoped: true },
  'POST /api/servers/start-all': { scope: 'lifecycle', workspaceScoped: true },
  'POST /api/servers/stop-all': { scope: 'lifecycle', workspaceScoped: true },
  'POST /api/servers/orphans/:id/stop': { scope: 'lifecycle', workspaceScoped: true },
  'DELETE /api/logs/:id': { scope: 'lifecycle', workspaceScoped: true },

  // ── Config: entries, workspaces, settings, backups ─────────────────────────────────────────────
  'POST /api/servers': { scope: 'config', workspaceScoped: true },
  'PUT /api/servers/:id': { scope: 'config', workspaceScoped: true },
  'PATCH /api/servers/:id': { scope: 'config', workspaceScoped: true },
  'DELETE /api/servers/:id': { scope: 'config', workspaceScoped: true },
  'PUT /api/servers/:id/secrets': { scope: 'config', workspaceScoped: true },
  'POST /api/workspaces': { scope: 'config', workspaceScoped: false },
  // The workspace is the subject, so the limit reads it from the path. Creating one stays panel-wide.
  'PATCH /api/workspaces/:id': { scope: 'config', workspaceScoped: 'path' },
  'DELETE /api/workspaces/:id': { scope: 'config', workspaceScoped: 'path' },
  'PATCH /api/settings': { scope: 'config', workspaceScoped: false },
  'PATCH /api/settings/workspace': { scope: 'config', workspaceScoped: true },
  'PUT /api/ddns': { scope: 'config', workspaceScoped: true },
  'POST /api/ddns/check': { scope: 'config', workspaceScoped: true },
  'PUT /api/ddns/credentials/:id': { scope: 'config', workspaceScoped: true },
  'DELETE /api/ddns/credentials/:id': { scope: 'config', workspaceScoped: true },
  'PUT /api/notifications/destinations/:id/token': { scope: 'config', workspaceScoped: true },
  'DELETE /api/notifications/destinations/:id/token': { scope: 'config', workspaceScoped: true },
  'POST /api/notifications/destinations/:id/test': { scope: 'config', workspaceScoped: true },
  'POST /api/notifications/destinations/:id/detect-chats': { scope: 'config', workspaceScoped: true },
  'POST /api/notifications/test-webhook': { scope: 'config', workspaceScoped: true },
  // An archive names no workspace and a restore writes any, so a workspace limit refuses these.
  'POST /api/backups': { scope: 'config', workspaceScoped: 'all' },
  'DELETE /api/backups/:name': { scope: 'config', workspaceScoped: 'all' },
  'POST /api/backups/restore': { scope: 'config', workspaceScoped: 'all' },
  'POST /api/host/temperature': { scope: 'config', workspaceScoped: false },
  'DELETE /api/host/temperature': { scope: 'config', workspaceScoped: false },

  // ── Admin: everything a stolen token would use to take the panel over ──────────────────────────
  'POST /api/settings/ui': { scope: 'admin', workspaceScoped: false },
  'DELETE /api/settings/ui': { scope: 'admin', workspaceScoped: false },
  'POST /api/settings/tls': { scope: 'admin', workspaceScoped: false },
  'DELETE /api/settings/tls': { scope: 'admin', workspaceScoped: false },
  'DELETE /api/auth/password': { scope: 'admin', workspaceScoped: false },

  // Account routes additionally require a session: a credential cannot mint another.
  'POST /api/auth/accounts': { scope: 'admin', workspaceScoped: false },
  'GET /api/auth/accounts': { scope: 'admin', workspaceScoped: false },
  'PATCH /api/auth/accounts/:id': { scope: 'admin', workspaceScoped: false },
  'DELETE /api/auth/accounts/:id': { scope: 'admin', workspaceScoped: false },
  'POST /api/auth/accounts/me/secret': { scope: 'read', workspaceScoped: false },
  'POST /api/proxy/engine': { scope: 'proxy', workspaceScoped: false },
  'POST /api/proxy/start': { scope: 'proxy', workspaceScoped: false },
  'POST /api/proxy/stop': { scope: 'proxy', workspaceScoped: false },
  'POST /api/proxy/apply': { scope: 'proxy', workspaceScoped: false },
  'POST /api/proxy/revert': { scope: 'proxy', workspaceScoped: false },
  'POST /api/proxy/routes/:id/retry-certificate': { scope: 'proxy', workspaceScoped: false },
  'PUT /api/proxy/certificates/:id': { scope: 'proxy', workspaceScoped: false },
  'DELETE /api/proxy/certificates/:id': { scope: 'proxy', workspaceScoped: false },
  'PATCH /api/proxy': { scope: 'proxy', workspaceScoped: false },
}

/**
 * The scope a request needs, or `null` when no rule names it. Exact match first, so a literal like
 * `/api/servers/start-all` is never read as `/api/servers/:id`.
 */
export function tokenScopesFor(method: string, path: string): ApiTokenScope | null {
  const rule = ruleFor(method.toUpperCase(), path)
  return rule === null ? null : rule.scope
}

function ruleFor(method: string, path: string): TokenScopeRule | null {
  const key = `${method.toUpperCase()} ${path}`
  const exact = RULES[key]
  if (exact !== undefined)
    return exact
  // Most segments first, so `/api/servers/:id/secrets` is tried before `/api/servers/:id`.
  const candidates = Object.entries(RULES)
    .filter(([candidate]) => candidate.startsWith(`${method.toUpperCase()} `))
    .sort(([left], [right]) => right.split('/').length - left.split('/').length)
  for (const [candidate, rule] of candidates) {
    const pattern = candidate.slice(method.length + 1)
    if (matches(pattern, path))
      return rule
  }
  return null
}

function matches(pattern: string, path: string): boolean {
  const want = pattern.split('/')
  const got = path.split('/')
  if (want.length !== got.length)
    return false
  return want.every((segment, index) => segment.startsWith(':') ? (got[index] ?? '').length > 0 : segment === got[index])
}

/** The value one `:param` of the matched pattern stands for, read through the same matcher as the rule. */
function pathParam(method: string, path: string, name: string): string | null {
  const want = `${method.toUpperCase()} `
  const candidates = Object.entries(RULES)
    .filter(([candidate]) => candidate.startsWith(want))
    .sort(([left], [right]) => right.split('/').length - left.split('/').length)
  const got = path.split('/')
  for (const [candidate] of candidates) {
    const pattern = candidate.slice(want.length).split('/')
    if (pattern.length !== got.length)
      continue
    if (!matches(pattern.join('/'), path))
      continue
    const index = pattern.indexOf(`:${name}`)
    return index === -1 ? null : got[index] ?? null
  }
  return null
}

export function tokenAllows(held: readonly ApiTokenScope[], needed: ApiTokenScope): boolean {
  if (held.includes('admin'))
    return true
  if (held.includes(needed))
    return true
  if (needed === 'read')
    return held.includes('config') || held.includes('lifecycle')
  if (needed === 'logs')
    return held.includes('config') || held.includes('lifecycle')
  return false
}

/**
 * Whether a credential covers one route. A `logs` route needs `logs` (or `read`, which a `logs`-only
 * credential stands in for) — but not `read` alone: a credential can watch state without reading what
 * the servers print, or read logs without being handed the panel's configuration.
 */
function allowsRoute(held: readonly ApiTokenScope[], rule: TokenScopeRule): boolean {
  if (rule.logs !== true)
    return tokenAllows(held, rule.scope)
  return tokenAllows(held, 'logs') || held.includes('read') || held.includes('lifecycle')
}

export function declaredTokenScopes(): Array<{ route: string, scope: ApiTokenScope, workspaceScoped: TokenScopeRule['workspaceScoped'] }> {
  return Object.entries(RULES).map(([route, rule]) => ({ route, scope: rule.scope, workspaceScoped: rule.workspaceScoped }))
}

export interface TokenScopeGuardDeps {
  /** The workspace a request without `?workspace=` resolves to; the limit is checked against it. */
  defaultWorkspaceId: () => string
}

/**
 * Refuses a token whose scopes do not cover the route, and any undeclared route (fail-closed).
 * Runs after the auth guard; a no-op for sessions and unarmed loopback, since scopes are about tokens.
 */
export function createTokenScopeGuard(deps: TokenScopeGuardDeps) {
  return async (c: Context, next: Next) => {
    const identity = c.get('identity') as AuthIdentity | undefined
    const account = identity?.account
    if (account === undefined) {
      await next()
      return
    }

    const method = c.req.method.toUpperCase()
    const path = new URL(c.req.url).pathname
    if (PUBLIC_API_PATHS.has(path)) {
      await next()
      return
    }
    const rule = ruleFor(method, path)
    if (rule === null) {
      // The guard runs before routing; an undeclared path answers 404, still fail-closed.
      throw new DetailedError(`no route for ${method} ${path}`, { statusCode: 404, code: 'NOT_FOUND' })
    }
    if (!allowsRoute(account.scopes, rule)) {
      throw new DetailedError(
        `this account has the ${account.scopes.join(', ')} scope${account.scopes.length === 1 ? '' : 's'} — ${method} ${path} needs \`${rule.scope}\``,
        { statusCode: 403, code: 'TOKEN_SCOPE', detail: { needed: rule.scope, held: account.scopes } },
      )
    }

    // An omitted or empty `?workspace=` acts on the default workspace, so the limit is checked against it.
    if (rule.workspaceScoped !== false && account.workspaces !== undefined) {
      if (rule.workspaceScoped === 'all') {
        throw new DetailedError(
          `this account is limited to ${account.workspaces.join(', ')} — ${method} ${path} spans every workspace, and a workspace limit cannot narrow it`,
          { statusCode: 403, code: 'TOKEN_SCOPE', detail: { workspaces: account.workspaces } },
        )
      }
      if (rule.workspaceScoped === 'path') {
        const named = pathParam(method, path, 'id')
        if (named !== null && !account.workspaces.includes(named)) {
          throw new DetailedError(
            `this account is limited to ${account.workspaces.join(', ')} — it cannot act on "${named}"`,
            { statusCode: 403, code: 'TOKEN_SCOPE', detail: { workspaces: account.workspaces } },
          )
        }
      }
      else {
        const asked = c.req.query('workspace')
        const target = asked !== undefined && asked.length > 0 ? asked : deps.defaultWorkspaceId()
        if (!account.workspaces.includes(target)) {
          throw new DetailedError(
            asked === undefined || asked.length === 0
              ? `this account is limited to ${account.workspaces.join(', ')} — a request naming no workspace acts on "${target}", which it may not use`
              : `this account is limited to ${account.workspaces.join(', ')} — it cannot act on "${asked}"`,
            { statusCode: 403, code: 'TOKEN_SCOPE', detail: { workspaces: account.workspaces } },
          )
        }
      }
    }

    // The `servers` narrowing, on the three routes that end a process. The workspace is read the same
    // way the limit reads it, so the pair checked here is the pair the handler acts on.
    if (rule.serverScoped === true && account.servers !== undefined) {
      const asked = c.req.query('workspace')
      const workspaceId = asked !== undefined && asked.length > 0 ? asked : deps.defaultWorkspaceId()
      const serverId = pathParam(method, path, 'id')
      if (serverId !== null && !grantAllowsServer({ workspaces: account.workspaces, servers: account.servers }, workspaceId, serverId)) {
        throw new DetailedError(
          `${serverGrantMessage(account.servers)} — it cannot touch "${serverId}" in workspace "${workspaceId}"`,
          { statusCode: 403, code: 'TOKEN_SCOPE', detail: { servers: account.servers, id: serverId, workspace: workspaceId } },
        )
      }
    }

    await next()
  }
}
