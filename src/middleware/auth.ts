import type { Context, MiddlewareHandler } from 'hono'
import type { AuthIdentity, AuthService } from '#src/services/auth'
import type { ActionOrigin } from '#src/shared/contracts'
import { DetailedError } from '@namesmt/utils'
import { invocation } from '#src/cli/io'
import { secureCookieFor, serializeCookie } from '#src/helpers/cookies'
import { isLoopbackRequest, requestIp } from '#src/middleware/loopback'
import { bearerToken, SESSION_COOKIE } from '#src/services/auth'
import { CLIENT_HEADER, clientLabel } from '#src/shared/client-label'

/**
 * Reachable before sign-in: the session routes, logout so an expired browser can still clear its
 * cookie, and the three `/api/openapi/*` shims. The shims answer without a session because they only
 * point at the document, which is public at `/openapi/*` exactly as it was before the shims existed.
 */
export const PUBLIC_API_PATHS: ReadonlySet<string> = new Set(['/api/auth/login', '/api/auth/session', '/api/auth/logout', '/api/openapi/spec.json', '/api/openapi/index.json', '/api/openapi/ui'])

/**
 * An identity a route hands to an in-process call of another route (the MCP server running a tool).
 * It travels in the request's `env`, which only code in this process can set: the server adapter
 * calls `app.fetch(request)` with none, so no network request can carry it.
 */
export const INTERNAL_IDENTITY: unique symbol = Symbol('home-hosted.internal-identity')
/** Who an in-process call is for, beside {@link INTERNAL_IDENTITY}: the channel the outer request came by. */
export const INTERNAL_ORIGIN: unique symbol = Symbol('home-hosted.internal-origin')
/** Only the in-process MCP start may request this step after the start guard runs. */
export const INTERNAL_FREE_PORT: unique symbol = Symbol('home-hosted.internal-free-port')

/** 401s from the guard carry this code so the SPA can route to the login view. */
export const AUTH_REQUIRED_CODE = 'AUTH_REQUIRED'
const AUTH_DISABLED_CODE = 'AUTH_DISABLED_REMOTE'

/**
 * The one place that reads a request's credentials. The peer address travels with it so a guessing
 * caller is rate-limited per address, like a failed sign-in.
 */
export function requestIdentity(c: Context, auth: AuthService, options: { slide?: boolean } = {}): AuthIdentity {
  const injected = (c.env as Record<symbol, unknown> | undefined)?.[INTERNAL_IDENTITY]
  if (injected !== undefined)
    return injected as AuthIdentity
  return auth.authenticate({
    cookieToken: auth.tokenFromCookie(c.req.header('cookie')),
    bearerToken: bearerToken(c.req.header('authorization')),
  }, { ...options, ip: requestIp(c) })
}

/** Where to look next: a caller on this machine has the owner routes, a remote one needs a token. */
function refusalHint(c: Context, auth: AuthService): string {
  const owner = `. From this machine, the owner CLI (\`${invocation()}\`) or the \`/_hh\` channel needs no account and answers the same question.`
  const remote = auth.apiTokenSet
    ? ` From anywhere else, send a token.`
    : ` From anywhere else, create one with \`${invocation()} account create <id> --scope read,lifecycle,config,proxy,admin\` and send it.`
  return isLoopbackRequest(c) ? owner : remote
}
/**
 * Why this caller may not use `/api`, or null. A stream re-asks on every ping, so it cannot outlive
 * a sign-out or an expired session.
 */
export function accessRefusal(c: Context, auth: AuthService, identity: AuthIdentity): DetailedError | null {
  if (identity.authenticated)
    return null
  if (auth.isArmed())
    return new DetailedError(`authentication required${refusalHint(c, auth)}`, { statusCode: 401, code: AUTH_REQUIRED_CODE })
  // No password, so only this machine may look; a proxied request carries forwarding headers.
  if (isLoopbackRequest(c))
    return null
  if (auth.isEnabled()) {
    return new DetailedError('authentication is enabled but no password is set — set one from the machine running the panel', {
      statusCode: 401,
      code: 'AUTH_UNARMED',
    })
  }
  return new DetailedError(`authentication is off, so only this machine may use the panel — create an account (\`${invocation()} account create <id> --scope read,lifecycle,config,proxy,admin\`) and turn authentication on to reach it through a proxy or from another machine`, {
    statusCode: 401,
    code: AUTH_DISABLED_CODE,
  })
}

export interface AuthGuardDeps {
  auth: AuthService
  now?: () => number
}

/**
 * Guards every `/api/*` route with the session cookie or a bearer token. A state-changing request
 * with an `Origin` must come from this host, which with `SameSite=Strict` closes CSRF.
 */
export function createAuthGuard(deps: AuthGuardDeps): MiddlewareHandler {
  return async (c, next) => {
    const path = c.req.path

    if (path.startsWith('/api')) {
      const method = c.req.method
      // A browser never attaches a bearer token by itself, so one cannot be a cross-site forgery.
      const viaToken = bearerToken(c.req.header('authorization')) !== null && requestIdentity(c, deps.auth).method === 'token'
      if (method !== 'GET' && method !== 'HEAD' && !viaToken) {
        const origin = c.req.header('origin')
        if (origin !== undefined) {
          const requestHost = c.req.header('host') ?? new URL(c.req.url).host
          let originHost: string | null = null
          try {
            originHost = new URL(origin).host
          }
          catch {
            originHost = null
          }
          if (originHost === null || originHost !== requestHost)
            throw new DetailedError('cross-origin request rejected', { statusCode: 403, code: 'CROSS_ORIGIN' })
        }
      }

      if (!PUBLIC_API_PATHS.has(path)) {
        const identity = requestIdentity(c, deps.auth)
        // Shared with the token-scope guard so the credential is resolved once.
        c.set('identity', identity)
        const refusal = accessRefusal(c, deps.auth, identity)
        if (refusal !== null) {
          if (refusal.code === AUTH_REQUIRED_CODE && deps.auth.apiTokenSet)
            c.header('WWW-Authenticate', 'Bearer realm="home-hosted"')
          throw refusal
        }

        // A session slides forward, so the cookie's expiry has to slide with it.
        if (deps.auth.isArmed() && identity.method === 'cookie' && identity.session !== null) {
          const maxAgeMs = deps.auth.refreshCookie(identity.session)
          if (maxAgeMs !== null) {
            c.header('Set-Cookie', serializeCookie(SESSION_COOKIE, identity.session.token, {
              maxAgeMs,
              secure: secureCookieFor(deps.auth.cookieSecureMode, new URL(c.req.url).protocol),
              sameSite: 'Strict',
              httpOnly: true,
            }))
          }
        }
      }
    }

    await next()
  }
}

export { SESSION_COOKIE }

/** Who asked, for history and the audit log. A cookie is a person at the panel; a bearer token a script or an agent. */
export function requestOrigin(c: Context, auth: AuthService): ActionOrigin {
  const injected = (c.env as Record<symbol, unknown> | undefined)?.[INTERNAL_ORIGIN]
  if (injected !== undefined)
    return injected as ActionOrigin
  // The guard's own answer: a request that ended its session no longer resolves to it.
  const identity = (c.get('identity') as AuthIdentity | undefined) ?? requestIdentity(c, auth)
  const client = clientLabel(c.req.header(CLIENT_HEADER))
  return {
    actor: identity.method === 'token' ? 'agent' : 'user',
    via: identity.method === 'token' ? 'api' : identity.method === 'cookie' ? 'ui' : 'open',
    ...(identity.account === undefined ? {} : { account: identity.account.id }),
    ...(client === undefined ? {} : { client }),
  }
}

export { isLoopbackRequest, requestIp } from '#src/middleware/loopback'
