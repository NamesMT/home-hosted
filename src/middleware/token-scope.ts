import type { Context, Next } from 'hono'
import type { ApiTokenScope } from '#src/config/secrets'
import { DetailedError } from '@namesmt/utils'
import { noRoute } from '#src/helpers/error'
import { guardIdentity, PUBLIC_API_PATHS } from '#src/middleware/auth'
import { tokenAllows } from '#src/shared/api-scopes'
import { bulkGrantMessage, grantAllowsServer, jobLogGrantMessage, serverGrantMessage } from '#src/shared/credential-grant'

/**
 * What an account needs for each route, declared once and never inside a handler. Scopes are
 * cumulative: `admin` implies the rest; `config`/`lifecycle` imply `read` and `logs`.
 */
export interface TokenScopeRule {
  scope: ApiTokenScope
  /**
   * `true`: limited by `?workspace=`. `'path'`: the workspace is the subject, named in the URL.
   * `'all'`: the route spans every workspace, so a limited account is refused outright.
   */
  workspaceScoped: boolean | 'path' | 'all'
  /** `true`: the `:id` must be one the account names. `'all'` and `'job-log'`: refused to any server limit. */
  serverScoped?: true | 'all' | 'job-log'
}

/** Every `/api` route, by `"METHOD /pattern"`. A test walks the spec and fails on any missing here. */
const RULES: Record<string, TokenScopeRule> = {
  // ── Reads: the whole snapshot, the live feed, logs, metrics ────────────────────────────────────
  'GET /api/state': { scope: 'read', workspaceScoped: false },
  'GET /api/meta': { scope: 'read', workspaceScoped: false },
  'GET /api/events': { scope: 'read', workspaceScoped: false },
  'GET /api/metrics': { scope: 'read', workspaceScoped: false },
  // The route narrows to the account's workspaces itself.
  'GET /api/log-search': { scope: 'logs', workspaceScoped: false },
  'GET /api/logs': { scope: 'logs', workspaceScoped: true },
  'GET /api/logs/:id': { scope: 'logs', workspaceScoped: true, serverScoped: true },
  'GET /api/logs/:id/download': { scope: 'logs', workspaceScoped: true, serverScoped: true },
  'GET /api/servers': { scope: 'read', workspaceScoped: true },
  'GET /api/servers/:id': { scope: 'read', workspaceScoped: true },
  'GET /api/servers/:id/usage': { scope: 'read', workspaceScoped: true, serverScoped: true },
  'GET /api/servers/:id/logs': { scope: 'logs', workspaceScoped: true, serverScoped: true },
  'GET /api/servers/:id/stream': { scope: 'read', workspaceScoped: true, serverScoped: true },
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
  'POST /api/mcp': { scope: 'logs', workspaceScoped: false },
  'GET /api/mcp': { scope: 'read', workspaceScoped: false },
  'DELETE /api/mcp': { scope: 'read', workspaceScoped: false },
  // Public routes: listed so the spec walk sees a declaration, skipped by the guard.
  'POST /api/auth/login': { scope: 'read', workspaceScoped: false },
  'POST /api/auth/logout': { scope: 'read', workspaceScoped: false },

  // ── Lifecycle: start, stop, restart, free a port, forget logs ──────────────────────────────────
  'POST /api/servers/:id/start': { scope: 'lifecycle', workspaceScoped: true, serverScoped: true },
  'POST /api/servers/:id/stop': { scope: 'lifecycle', workspaceScoped: true, serverScoped: true },
  'POST /api/servers/:id/restart': { scope: 'lifecycle', workspaceScoped: true, serverScoped: true },
  'POST /api/servers/:id/snooze': { scope: 'lifecycle', workspaceScoped: true, serverScoped: true },
  'DELETE /api/servers/:id/snooze': { scope: 'lifecycle', workspaceScoped: true, serverScoped: true },
  'POST /api/servers/:id/free-port': { scope: 'lifecycle', workspaceScoped: true },
  'POST /api/servers/:id/deploy': { scope: 'lifecycle', workspaceScoped: true, serverScoped: true },
  'GET /api/jobs': { scope: 'read', workspaceScoped: true },
  'POST /api/jobs': { scope: 'config', workspaceScoped: true },
  'GET /api/jobs/:id': { scope: 'read', workspaceScoped: true },
  'PATCH /api/jobs/:id': { scope: 'config', workspaceScoped: true },
  'DELETE /api/jobs/:id': { scope: 'config', workspaceScoped: true },
  'PUT /api/jobs/:id/secrets': { scope: 'config', workspaceScoped: true },
  'POST /api/jobs/:id/run': { scope: 'lifecycle', workspaceScoped: true },
  'POST /api/jobs/:id/stop': { scope: 'lifecycle', workspaceScoped: true },
  'GET /api/jobs/:id/log': { scope: 'logs', workspaceScoped: true, serverScoped: 'job-log' },
  'GET /api/jobs/:id/runs': { scope: 'read', workspaceScoped: true },
  'GET /api/jobs/:id/runs/:runId': { scope: 'read', workspaceScoped: true, serverScoped: 'job-log' },
  'POST /api/servers/:id/clear-logs': { scope: 'lifecycle', workspaceScoped: true, serverScoped: true },
  'POST /api/servers/start-all': { scope: 'lifecycle', workspaceScoped: true, serverScoped: 'all' },
  'POST /api/servers/stop-all': { scope: 'lifecycle', workspaceScoped: true, serverScoped: 'all' },
  'POST /api/servers/orphans/:id/stop': { scope: 'lifecycle', workspaceScoped: true },
  'DELETE /api/logs/:id': { scope: 'lifecycle', workspaceScoped: true, serverScoped: true },

  // ── Config: entries, workspaces, settings, backups ─────────────────────────────────────────────
  'POST /api/servers': { scope: 'config', workspaceScoped: true },
  'PUT /api/servers/:id': { scope: 'config', workspaceScoped: true },
  'PATCH /api/servers/:id': { scope: 'config', workspaceScoped: true },
  'DELETE /api/servers/:id': { scope: 'config', workspaceScoped: true },
  // `config`: whoever holds the secret can deploy, without an account.
  'PUT /api/servers/:id/deploy-hook': { scope: 'config', workspaceScoped: true },
  'DELETE /api/servers/:id/deploy-hook': { scope: 'config', workspaceScoped: true },
  'PUT /api/servers/:id/secrets': { scope: 'config', workspaceScoped: true },
  'POST /api/workspaces': { scope: 'config', workspaceScoped: false },
  // The workspace is the subject, so the limit reads it from the path. Creating one stays panel-wide.
  'PATCH /api/workspaces/:id': { scope: 'config', workspaceScoped: 'path' },
  'DELETE /api/workspaces/:id': { scope: 'config', workspaceScoped: 'path' },
  'PATCH /api/settings': { scope: 'config', workspaceScoped: false },
  'PATCH /api/settings/workspace': { scope: 'config', workspaceScoped: true },
  // `config`: it holds what a value was before, and undoing is a write.
  'GET /api/config-history': { scope: 'config', workspaceScoped: true },
  'POST /api/config-history/:id/undo': { scope: 'config', workspaceScoped: true },
  'GET /api/settings/history': { scope: 'config', workspaceScoped: 'all' },
  'POST /api/settings/history/:id/undo': { scope: 'config', workspaceScoped: 'all' },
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
  'POST /api/backups/:name/copy': { scope: 'config', workspaceScoped: 'all' },
  'POST /api/backups/:name/test': { scope: 'config', workspaceScoped: 'all' },
  'POST /api/backups/restore': { scope: 'config', workspaceScoped: 'all' },
  // The password opens every automatic archive, so it follows the archive routes.
  'PUT /api/settings/backup-password': { scope: 'config', workspaceScoped: 'all' },
  'DELETE /api/settings/backup-password': { scope: 'config', workspaceScoped: 'all' },
  // It sets the command the host monitor runs, for the whole panel.
  'POST /api/host/temperature': { scope: 'config', workspaceScoped: 'all' },
  'DELETE /api/host/temperature': { scope: 'config', workspaceScoped: 'all' },

  // ── Admin: everything a stolen token would use to take the panel over ──────────────────────────
  // Every account's doings, in every workspace.
  'GET /api/audit': { scope: 'admin', workspaceScoped: 'all' },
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
  'POST /api/auth/accounts/me/two-step': { scope: 'read', workspaceScoped: false },
  'POST /api/auth/accounts/me/two-step/confirm': { scope: 'read', workspaceScoped: false },
  'DELETE /api/auth/accounts/me/two-step': { scope: 'read', workspaceScoped: false },
  'POST /api/proxy/engine': { scope: 'proxy', workspaceScoped: false },
  'POST /api/proxy/start': { scope: 'proxy', workspaceScoped: false },
  'POST /api/proxy/stop': { scope: 'proxy', workspaceScoped: false },
  'POST /api/proxy/apply': { scope: 'proxy', workspaceScoped: false },
  'POST /api/proxy/revert': { scope: 'proxy', workspaceScoped: false },
  'POST /api/proxy/routes': { scope: 'proxy', workspaceScoped: false },
  'PATCH /api/proxy/routes/:id': { scope: 'proxy', workspaceScoped: false },
  'DELETE /api/proxy/routes/:id': { scope: 'proxy', workspaceScoped: false },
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
  return ruleFor(method.toUpperCase(), path)?.rule.scope ?? null
}

const patterns = Object.entries(RULES).map(([key, rule]) => {
  const [method, route] = key.split(' ')
  const segments = route!.split('/')
  return { method, segments, rule, idIndex: segments.indexOf(':id') }
})

/** Match once and decode the id as the handler will. Never authorize a different spelling. */
function ruleFor(method: string, path: string): { rule: TokenScopeRule, id?: string } | null {
  const exact = RULES[`${method} ${path}`]
  if (exact !== undefined && !path.includes(':'))
    return { rule: exact }
  const got = path.split('/')
  for (const candidate of patterns) {
    const { segments, rule, idIndex } = candidate
    if (candidate.method !== method || segments.length !== got.length)
      continue
    if (!segments.every((segment, index) => segment.startsWith(':') ? Boolean(got[index]) : segment === got[index]))
      continue
    try {
      return { rule, id: idIndex === -1 ? undefined : decodeURIComponent(got[idIndex]!) }
    }
    catch {
      return null
    }
  }
  return null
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
 * Runs for both bearer and session accounts. Unarmed loopback has no account.
 */
export function createTokenScopeGuard(deps: TokenScopeGuardDeps) {
  return async (c: Context, next: Next) => {
    const account = guardIdentity(c)?.account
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
    const match = ruleFor(method, path)
    if (match === null) {
      // The guard runs before routing; an undeclared path answers 404, still fail-closed.
      throw noRoute(method, path)
    }
    const { rule } = match
    if (!tokenAllows(account.scopes, rule.scope)) {
      throw new DetailedError(
        `this account has the ${account.scopes.join(', ')} scope${account.scopes.length === 1 ? '' : 's'} — ${method} ${path} needs \`${rule.scope}\``,
        { statusCode: 403, code: 'TOKEN_SCOPE', detail: { needed: rule.scope, held: account.scopes } },
      )
    }

    // An omitted or empty `?workspace=` acts on the default workspace, so the limits are checked against it.
    const asked = c.req.query('workspace') || undefined
    if (rule.workspaceScoped !== false && account.workspaces !== undefined) {
      if (rule.workspaceScoped === 'all') {
        throw new DetailedError(
          `this account is limited to ${account.workspaces.join(', ')} — ${method} ${path} spans every workspace, and a workspace limit cannot narrow it`,
          { statusCode: 403, code: 'TOKEN_SCOPE', detail: { workspaces: account.workspaces } },
        )
      }
      if (rule.workspaceScoped === 'path') {
        const named = match.id
        if (named === undefined || !account.workspaces.includes(named)) {
          throw new DetailedError(
            `this account is limited to ${account.workspaces.join(', ')} — it cannot act on "${named}"`,
            { statusCode: 403, code: 'TOKEN_SCOPE', detail: { workspaces: account.workspaces } },
          )
        }
      }
      else {
        const target = asked ?? deps.defaultWorkspaceId()
        if (!account.workspaces.includes(target)) {
          throw new DetailedError(
            asked === undefined
              ? `this account is limited to ${account.workspaces.join(', ')} — a request naming no workspace acts on "${target}", which it may not use`
              : `this account is limited to ${account.workspaces.join(', ')} — it cannot act on "${asked}"`,
            { statusCode: 403, code: 'TOKEN_SCOPE', detail: { workspaces: account.workspaces } },
          )
        }
      }
    }

    if (rule.serverScoped !== undefined && account.servers !== undefined) {
      if (rule.serverScoped === 'all')
        throw new DetailedError(bulkGrantMessage(), { statusCode: 403, code: 'TOKEN_SCOPE', detail: { servers: account.servers } })
      if (rule.serverScoped === 'job-log')
        throw new DetailedError(jobLogGrantMessage(), { statusCode: 403, code: 'TOKEN_SCOPE', detail: { servers: account.servers } })
      const workspaceId = asked ?? deps.defaultWorkspaceId()
      const serverId = match.id
      if (serverId === undefined || !grantAllowsServer(account, workspaceId, serverId)) {
        throw new DetailedError(
          `${serverGrantMessage(account.servers)} — refused ${method} ${path} in workspace "${workspaceId}"`,
          { statusCode: 403, code: 'TOKEN_SCOPE', detail: { servers: account.servers, id: serverId, workspace: workspaceId } },
        )
      }
    }

    await next()
  }
}
