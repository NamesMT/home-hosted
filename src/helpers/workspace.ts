import type { Context } from 'hono'
import type { AuthIdentity } from '#src/services/auth'
import type { WorkspaceRuntime } from '#src/services/panel'
import { DetailedError } from '@namesmt/utils'
import { type } from 'arktype'
import { WorkspaceError } from '#src/config/workspaces'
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
 * The workspaces a credential may read, or `null` for no narrowing.
 *
 * The token-scope guard checks routes that name a workspace. A panel-wide route that publishes
 * per-workspace data asks this instead, so the guard, the feed, the scrape and the snapshots agree.
 * A session of a limited account is narrowed too.
 */
export function workspaceLimit(c: Context): string[] | null {
  // Reuse the guard's resolved identity: a second `requestIdentity` would slide the session.
  const identity = (c.get as (key: string) => unknown)('identity') as AuthIdentity | undefined
  return identity?.account?.workspaces ?? null
}

export function limitAllows(limit: string[] | null, workspaceId: string): boolean {
  return limit === null || limit.includes(workspaceId)
}
