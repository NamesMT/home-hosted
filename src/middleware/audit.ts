import type { Context, MiddlewareHandler } from 'hono'
import type { AuditLog } from '#src/services/audit-log'
import type { AuthService } from '#src/services/auth'
import type { ActionOrigin } from '#src/shared/contracts'
import { matchedRoutes } from 'hono/route'
import { guardIdentity, requestOrigin } from '#src/middleware/auth'
import { localControlRefusal, localOrigin } from '#src/middleware/local-control'
import { isRecord } from '#src/shared/shape'

declare module 'hono' {
  interface ContextVariableMap {
    resolvedWorkspaceId?: string
    createdServerId?: string
  }
}

/** Reads by another verb, or a session's own housekeeping: recording them would only bury the changes. */
const NOT_CHANGES = new Set(['POST /api/mcp', 'POST /_hh/mcp', 'POST /api/auth/logout', 'POST /api/backups/:name/test'])

/**
 * Records every change asked for over `/api` or `/_hh`. Before the guards, so a refusal is recorded
 * too, but only for a caller the panel knows: a stranger's failed attempts would fill the log and push
 * out what matters. `/_hh/api` and an MCP call reach the `/api` route in-process and are recorded there.
 */
export function createAudit(deps: { audit?: AuditLog, auth: AuthService, runtimeToken: string }): MiddlewareHandler {
  const refusals = new RefusalLimit()
  return async (c, next) => {
    const { audit } = deps
    if (audit === undefined || c.req.method === 'GET' || c.req.method === 'HEAD')
      return next()
    const started = Date.now()
    await next()

    const route = routeOf(c)
    if (route === null)
      return
    const action = `${c.req.method} ${route}`
    if (NOT_CHANGES.has(action) || isPlan(c, route))
      return
    const origin = originFor(c, deps, action)
    if (origin === null)
      return
    const { status } = c.res
    const outcome = status >= 500 ? 'failed' : status >= 400 ? 'refused' : route.endsWith('/backups/restore') ? await restoreOutcome(c) : 'ok'
    // A failure may have changed something, so only a refusal is ever left out.
    if (outcome === 'refused' && !refusals.take(origin.account ?? origin.via ?? '', started))
      return
    const code = status < 400 ? undefined : await refusalCode(c)
    audit.append({
      at: new Date(started).toISOString(),
      ...origin,
      action,
      workspace: c.get('resolvedWorkspaceId') ?? (c.req.query('workspace') || undefined),
      id: c.get('createdServerId') ?? targetOf(route, c.req.path),
      fields: status < 400 && (c.req.method === 'PATCH' || c.req.method === 'PUT') ? await bodyKeys(c) : undefined,
      outcome,
      status,
      code,
      durationMs: Date.now() - started,
    })
  }
}

/** Refusals kept per caller and minute: an account with little access must not push the changes out of the log. */
const REFUSALS_A_MINUTE = 20

class RefusalLimit {
  private minute = 0
  private readonly counts = new Map<string, number>()

  take(caller: string, now: number): boolean {
    const minute = Math.floor(now / 60_000)
    if (minute !== this.minute) {
      this.minute = minute
      this.counts.clear()
    }
    const count = (this.counts.get(caller) ?? 0) + 1
    this.counts.set(caller, count)
    return count <= REFUSALS_A_MINUTE
  }
}

/** A restore answers 200 whatever happened, with the reason in its plan: nothing written, or stopped part way. */
async function restoreOutcome(c: Context): Promise<'ok' | 'refused' | 'failed'> {
  try {
    const plan = await c.res.clone().json() as { error?: unknown, needsPassword?: unknown, applied?: unknown[] }
    if (plan.needsPassword !== true && typeof plan.error !== 'string')
      return 'ok'
    return (plan.applied ?? []).length === 0 ? 'refused' : 'failed'
  }
  catch {
    return 'ok'
  }
}

/** The declared path that answered: the most literal match, never a middleware's or the UI's wildcard. */
function routeOf(c: Context): string | null {
  const paths = matchedRoutes(c).map(route => route.path).filter(path => !path.includes('*'))
  const variables = (path: string): number => path.split(':').length
  return paths.sort((a, b) => variables(a) - variables(b))[0] ?? null
}

function targetOf(route: string, path: string): string | undefined {
  const index = route.split('/').findIndex(segment => segment === ':id' || segment === ':name')
  const raw = index === -1 ? undefined : path.split('/')[index]
  try {
    return raw === undefined ? undefined : decodeURIComponent(raw)
  }
  catch {
    return undefined
  }
}

/** `null` when nothing identified the caller. */
function originFor(c: Context, deps: { auth: AuthService, runtimeToken: string }, action: string): ActionOrigin | null {
  if (c.req.path.startsWith('/_hh/'))
    return localControlRefusal(c, deps.runtimeToken) === null ? localOrigin(c) : null
  const identity = guardIdentity(c)
  // The guard skips the sign-in route; its handler leaves the identity once the secret was right.
  if (action === 'POST /api/auth/login' ? identity === undefined : identity === undefined || (!identity.authenticated && c.res.status === 401))
    return null
  return requestOrigin(c, deps.auth)
}

/** A backup or a restore without its confirmation only answers what it would do. */
function isPlan(c: Context, route: string): boolean {
  return (route.startsWith('/_hh/backups') || route === '/api/backups/restore')
    && !['1', 'true'].includes(c.req.query('confirm') ?? '')
}

/** The keys of the JSON body a handler already read (Hono keeps it). */
async function bodyKeys(c: Context): Promise<string[] | undefined> {
  try {
    const value: unknown = await c.req.json()
    const keys = isRecord(value) ? Object.keys(value) : []
    return keys.length === 0 ? undefined : keys
  }
  catch {
    return undefined
  }
}

async function refusalCode(c: Context): Promise<string | undefined> {
  try {
    const { code } = await c.res.clone().json() as { code?: unknown }
    return typeof code === 'string' ? code : undefined
  }
  catch {
    return undefined
  }
}
