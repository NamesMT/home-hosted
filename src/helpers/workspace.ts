import type { Context } from 'hono'
import type { WorkspaceRuntime } from '#src/services/panel'
import type { ServerView } from '#src/shared/contracts'
import { DetailedError } from '@namesmt/utils'
import { type } from 'arktype'
import { routePath } from 'hono/route'
import { WorkspaceError } from '#src/config/workspaces'
import { guardIdentity } from '#src/middleware/auth'
import { grantAllowsServer } from '#src/shared/credential-grant'
import { lazy } from '#src/shared/lazy'

/**
 * The one query key every workspace-scoped route reads. Strict: a misspelt `?worspace=` must be a
 * refused key, never a run against the default workspace. A route adding a key writes
 * `extra.merge(workspaceQuerySchema)` — `merge` keeps the argument's strictness.
 */
export const workspaceQuerySchema = lazy(() => type({ 'workspace?': 'string' }).onUndeclaredKey('reject'))

/**
 * Resolves the workspace a request is about. Omitted means the default workspace; naming one that
 * does not exist is a 404, never a fallback.
 */
export function requireWorkspace(select: (id?: string) => WorkspaceRuntime, id?: string): WorkspaceRuntime {
  try {
    return select(id)
  }
  catch (error) {
    if (error instanceof WorkspaceError)
      throw new DetailedError(error.message, { statusCode: 404, code: 'UNKNOWN_WORKSPACE' })
    throw error
  }
}

/**
 * The workspace a `?workspace=`-scoped route acts on, from the query its `validate('query', …)` already
 * checked. One call instead of threading `requireWorkspace` and the panel through every handler.
 */
export function workspaceOf(c: Context, deps: { panel: { requireWorkspace: (id?: string) => WorkspaceRuntime } }): WorkspaceRuntime {
  const valid = (c.req.valid as (target: 'query') => { workspace?: unknown } | undefined)('query')
  // A route without the query validator would silently act on the default workspace.
  if (valid === undefined)
    throw new Error(`${c.req.method} ${routePath(c)} reads ?workspace= without validate('query', …)`)
  const id = typeof valid.workspace === 'string' ? valid.workspace : undefined
  const runtime = requireWorkspace(selected => deps.panel.requireWorkspace(selected), id)
  c.set('resolvedWorkspaceId', runtime.id)
  return runtime
}

/**
 * The workspaces a credential (a session too) may read, or `null` for no narrowing. The token-scope
 * guard checks routes that name a workspace; a panel-wide route publishing per-workspace data asks this.
 */
export function workspaceLimit(c: Context): string[] | null {
  return guardIdentity(c)?.account?.workspaces ?? null
}

/** Whether this caller may read what the server printed. A route naming one server leaves it to the scope guard. */
export function mayReadLog(c: Context, workspaceId: string, serverId: string): boolean {
  const account = guardIdentity(c)?.account
  return account === undefined || grantAllowsServer(account, workspaceId, serverId)
}

/** A job's log, which no server limit can name. */
export function mayReadJobLogs(c: Context): boolean {
  return guardIdentity(c)?.account?.servers === undefined
}

/** Whether the account is limited at all, to workspaces or to servers: what the whole panel printed is not for it. */
export function isLimited(c: Context): boolean {
  return workspaceLimit(c) !== null || !mayReadJobLogs(c)
}

/** The server as this caller may see it: what a server outside its limit printed, or ran, is left out. */
export function readableView<T extends Omit<ServerView, 'config'>>(c: Context, workspaceId: string, view: T): T {
  if (mayReadLog(c, workspaceId, view.id))
    return view
  const { lastStderr: _lastStderr, deploy, ...rest } = view
  const { lastError: _deployError, ...lastDeploy } = deploy ?? { running: false }
  return {
    ...rest,
    ...(deploy === undefined ? {} : { deploy: lastDeploy }),
    lastError: view.lastError === null ? null : 'this account may not read what this server printed',
    history: { ...view.history, events: view.history.events.map(event => ({ ...event, detail: '' })) },
  } as T
}

/** How far a panel-wide answer is cut down for one caller. */
export interface Reader {
  /** The workspaces it may read; `null` for all. */
  limit: string[] | null
  isLimited: boolean
  view: <T extends Omit<ServerView, 'config'>>(workspaceId: string, view: T) => T
}

export function readerOf(c: Context): Reader {
  return { limit: workspaceLimit(c), isLimited: isLimited(c), view: (workspaceId, view) => readableView(c, workspaceId, view) }
}

export function limitAllows(limit: readonly string[] | null, workspaceId: string): boolean {
  return limit === null || limit.includes(workspaceId)
}

/**
 * The workspaces whose config declares `serverId`, to send a caller that guessed the wrong one to the
 * right one. A limited credential is told only about the workspaces it may use.
 */
export function workspacesDeclaring(panel: { workspaces: () => readonly WorkspaceRuntime[] }, serverId: string, limit: readonly string[] | null): string[] {
  return panel.workspaces()
    .filter(runtime => limitAllows(limit, runtime.id) && runtime.store.getServer(serverId) !== undefined)
    .map(runtime => runtime.id)
}
