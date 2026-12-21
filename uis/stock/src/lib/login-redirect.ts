/**
 * The login guard's decision, as a pure function.
 *
 * Kept out of `router.ts` so it is testable without a DOM: importing that module runs
 * `createWebHistory()`, which needs a `window`.
 */

/** The minimum a session has to answer, so a test needs no full `SessionView`. */
export interface LoginSession {
  authRequired?: boolean
  authenticated?: boolean
  passwordSet?: boolean
}

/**
 * Whether the guard should turn this navigation away, and to where.
 *
 * Pure, so the rule is testable without a router: the session shape is the whole input.
 */
export function loginRedirect(
  to: { name?: unknown, fullPath: string },
  session: { authRequired?: boolean, authenticated?: boolean, passwordSet?: boolean } | null,
): { name: 'login' | 'global-overview', query?: { next: string }, replace?: true } | null {
  const required = session?.authRequired === true
  const authenticated = session?.authenticated === true

  if (required && !authenticated && to.name !== 'login')
    return { name: 'login', ...(to.fullPath === '/' ? {} : { query: { next: to.fullPath } }) }
  // Only a signed-in visitor leaves /login; the no-password first-run variant must render.
  if (to.name === 'login' && authenticated)
    return { name: 'global-overview', replace: true }
  return null
}
