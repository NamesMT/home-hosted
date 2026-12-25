import type { Context } from 'hono'
import type { AppDeps } from '#src/app'
import type { AuthIdentity } from '#src/services/auth'
import type { LoginRequest } from '#src/shared/contracts'
import { DetailedError } from '@namesmt/utils'
import { type } from 'arktype'
import { describeRoute } from 'hono-openapi'
import { requireOwner, requireSession } from '#src/api/session-required'
import { invocation } from '#src/cli/io'
import { AccountError, scopeCatalogue } from '#src/config/secrets'
import { secureCookieFor, serializeCookie } from '#src/helpers/cookies'
import { appFactory } from '#src/helpers/factory'
import { ERROR_RESPONSES, jsonBody } from '#src/helpers/openapi'
import { validate } from '#src/helpers/validator'
import { requestIdentity, SESSION_COOKIE } from '#src/middleware/auth'
import { createBodyCeiling } from '#src/middleware/body-limit'
import { requestIp } from '#src/middleware/loopback'
import { checkExposure, checkProxyExposure } from '#src/services/exposure'
import { tokenAllows } from '#src/shared/api-scopes'
import { accountCreatedBodySchema, accountCreateSchema, accountIdBodySchema, accountListSchema, accountPatchSchema, accountSecretSchema, loginSchema, okResponseSchema, sessionViewSchema } from '#src/shared/contracts'
import { lazy } from '#src/shared/lazy'
import { credentialOf } from '#src/shared/meta'

/** An account id, as the account routes take it. Ids are lowercase slugs. */
const accountIdParam = lazy(() => type({ id: 'string >= 1' }))

/** `Secure` only helps over TLS, and would break plain http on a LAN. */
function secureCookie(c: Context, deps: AppDeps): boolean {
  return secureCookieFor(deps.auth.cookieSecureMode, new URL(c.req.url).protocol)
}

export function createAuthRoute(deps: AppDeps) {
  return appFactory.createApp()
    .get(
      '/auth/session',
      describeRoute({
        tags: ['auth'],
        summary: 'Who this request is, and how the panel is protected',
        responses: { 200: { description: 'Session', content: jsonBody(sessionViewSchema) } },
      }),
      (c) => {
        const identity = requestIdentity(c, deps.auth)
        return c.json(deps.auth.sessionView(identity.authenticated, credentialOf(identity)))
      },
    )

    .post(
      '/auth/login',
      describeRoute({
        tags: ['auth'],
        summary: 'Exchange an account id and secret for a session cookie',
        responses: {
          200: { description: 'Signed in', content: jsonBody(sessionViewSchema) },
          400: ERROR_RESPONSES[400],
          401: { description: 'Wrong account id or secret (`LOGIN_FAILED`)' },
          409: { description: 'No account can sign in yet (`LOGIN_FAILED`)' },
          429: { description: 'Too many failed attempts (`LOGIN_THROTTLED`); `Retry-After` and `detail.retryAfterMs` say when to try again' },
        },
      }),
      /**
       * Unauthenticated, so bounded tighter than the panel-wide 1 MB. Not `hono/body-limit`: it re-wraps
       * the request, which breaks under srvx's `PatchedRequest` (a 500).
       */
      createBodyCeiling(4096, 'the login request is too large', 'PAYLOAD_TOO_LARGE'),
      validate('json', loginSchema),
      (c) => {
        const body: LoginRequest = c.req.valid('json')
        const outcome = deps.auth.login(body.id, body.secret, requestIp(c))

        if (!outcome.ok) {
          if (outcome.retryAfterMs !== undefined)
            c.header('Retry-After', String(Math.ceil(outcome.retryAfterMs / 1000)))
          // A throttle is its own code: waiting fixes it, retyping does not.
          throw new DetailedError(outcome.error, {
            statusCode: outcome.status,
            code: outcome.status === 429 ? 'LOGIN_THROTTLED' : 'LOGIN_FAILED',
            ...(outcome.retryAfterMs === undefined ? {} : { detail: { retryAfterMs: outcome.retryAfterMs } }),
          })
        }

        c.header('Set-Cookie', serializeCookie(SESSION_COOKIE, outcome.token, {
          maxAgeMs: outcome.maxAgeMs,
          secure: secureCookie(c, deps),
          sameSite: 'Strict',
          httpOnly: true,
        }))

        // This route has no guard before it; the audit log reads who signed in from here.
        const signedIn = { authenticated: true, method: 'cookie', session: null, account: { id: body.id } }
        ;(c.set as (key: string, value: unknown) => void)('identity', signedIn)
        return c.json(deps.auth.sessionView(true, { kind: 'session' }))
      },
    )

    .post(
      '/auth/logout',
      describeRoute({
        tags: ['auth'],
        summary: 'Drop the session cookie',
        responses: { 200: { description: 'Signed out', content: jsonBody(okResponseSchema) } },
      }),
      (c) => {
        deps.auth.logout(deps.auth.tokenFromCookie(c.req.header('cookie')))
        c.header('Set-Cookie', serializeCookie(SESSION_COOKIE, '', {
          maxAgeMs: 0,
          secure: secureCookie(c, deps),
          sameSite: 'Strict',
          httpOnly: true,
        }))
        return c.json({ ok: true })
      },
    )

    /**
     * Create an account. Session only, and `admin`-scoped: a token that could mint another credential
     * could make itself permanent.
     */
    .post(
      '/auth/accounts',
      describeRoute({
        tags: ['auth'],
        summary: 'Create an account (signed-in session required)',
        description: 'The secret is returned **once**; only a hash is stored. Omit `secret` to have the panel generate one.',
        responses: {
          201: { description: 'The account, with its secret shown once', content: jsonBody(accountCreatedBodySchema) },
          400: ERROR_RESPONSES[400],
          401: ERROR_RESPONSES[401],
          403: { description: 'Needs a session and the `admin` scope (`SESSION_REQUIRED`)' },
          409: { description: 'An account with that id already exists (`ACCOUNT_EXISTS`)' },
        },
      }),
      validate('json', accountCreateSchema),
      (c) => {
        requireAdminSession(c, deps, 'creating an account')
        const body = c.req.valid('json')
        try {
          const created = deps.secrets.createAccount({
            id: body.id,
            ...(body.label === undefined ? {} : { label: body.label }),
            scopes: body.scopes,
            ...(body.workspaces === undefined ? {} : { workspaces: body.workspaces }),
            ...(body.servers === undefined ? {} : { servers: body.servers }),
            ...(body.secret === undefined ? {} : { secret: body.secret }),
          })
          deps.auth.notifyCredentialsChanged()
          return c.json({ account: created.account, secret: created.secret }, 201)
        }
        catch (error) {
          throw accountFailure(error)
        }
      },
    )

    .get(
      '/auth/accounts',
      describeRoute({
        tags: ['auth'],
        summary: 'Every account, without its secret (signed-in session required)',
        description: '`servers` absent is every server and `[]` is none. `scopes` lists every scope and whether a workspace limit narrows it.',
        responses: { 200: { description: 'The accounts', content: jsonBody(accountListSchema) }, 401: ERROR_RESPONSES[401], 403: { description: 'Needs a session and the `admin` scope' } },
      }),
      (c) => {
        requireAdminSession(c, deps, 'listing accounts')
        // The catalogue rides with the list so no UI re-decides which scopes are panel-wide.
        return c.json({ accounts: deps.auth.listAccounts(), scopes: scopeCatalogue() })
      },
    )

    .patch(
      '/auth/accounts/:id',
      describeRoute({
        tags: ['auth'],
        summary: 'Change an account\'s label, scopes, limits, enabled flag or temporary access (session required)',
        description: '`temporary` adds scopes for up to 7 days: `{ scopes, minutes }`. It replaces a grant still running, and `null` ends it. `null` for `workspaces` or `servers` lifts that limit, and `servers: []` allows none. An account that holds `admin` only this way cannot manage accounts, switch authentication off or install a UI. Refused when it would lock the panel: disabling the account that is asking (`CANNOT_REVOKE_SELF`) or the last one that can sign in (`LAST_ACCOUNT`), or leaving no enabled account with `admin` (`LAST_ADMIN`).',
        responses: { 200: { description: 'Updated', content: jsonBody(accountIdBodySchema) }, 400: ERROR_RESPONSES[400], 401: ERROR_RESPONSES[401], 403: { description: 'Needs a session and the `admin` scope' }, 404: ERROR_RESPONSES[404] },
      }),
      validate('param', accountIdParam),
      validate('json', accountPatchSchema),
      (c) => {
        const identity = requireAdminSession(c, deps, 'changing an account')
        const { id } = c.req.valid('param')
        const body = c.req.valid('json')
        const current = deps.auth.listAccounts().find(entry => entry.id === id)
        if (current === undefined)
          throw unknownAccount(id)
        assertKeepsAWayIn(deps, identity, id, {
          enabled: body.enabled ?? current.enabled,
          scopes: body.scopes ?? current.scopes,
        })
        let updated
        try {
          updated = deps.auth.updateAccount(id, body)
        }
        catch (error) {
          throw accountFailure(error)
        }
        if (updated === null)
          throw unknownAccount(id)
        return c.json({ account: updated })
      },
    )

    .delete(
      '/auth/accounts/:id',
      describeRoute({
        tags: ['auth'],
        summary: 'Revoke an account, and end its sessions (signed-in session required)',
        description: 'Refused for the account that is asking (`CANNOT_REVOKE_SELF`), the last account that can sign in (`LAST_ACCOUNT`), and the last enabled account with `admin` (`LAST_ADMIN`) — each would lock the panel.',
        responses: { 200: { description: 'Revoked', content: jsonBody(okResponseSchema) }, 400: ERROR_RESPONSES[400], 401: ERROR_RESPONSES[401], 403: { description: 'Needs a session and the `admin` scope' }, 404: ERROR_RESPONSES[404] },
      }),
      validate('param', accountIdParam),
      (c) => {
        const identity = requireAdminSession(c, deps, 'revoking an account')
        const { id } = c.req.valid('param')
        assertKeepsAWayIn(deps, identity, id, null)
        if (!deps.auth.revokeAccount(id))
          throw unknownAccount(id)
        return c.json({ ok: true })
      },
    )

    /** Change your own secret. The current one is required, so a stolen cookie cannot take over for good. */
    .post(
      '/auth/accounts/me/secret',
      describeRoute({
        tags: ['auth'],
        summary: 'Set a new secret for the signed-in account (signed-in session required)',
        description: 'Needs the current one: `{ currentSecret, newSecret }`. Keeps the session that made the change and ends the account\'s others.',
        responses: { 200: { description: 'Updated', content: jsonBody(okResponseSchema) }, 400: ERROR_RESPONSES[400], 401: { description: '`currentSecret` is wrong (`CURRENT_PASSWORD_WRONG`), or no session' }, 403: { description: 'Needs a signed-in session (`SESSION_REQUIRED`)' } },
      }),
      validate('json', accountSecretSchema),
      (c) => {
        const identity = requireSession(c, deps, 'changing an account secret', `${invocation()} account secret <id>`)
        const accountId = identity.account?.id
        if (accountId === undefined)
          throw new DetailedError('a session must belong to an account', { statusCode: 403, code: 'SESSION_REQUIRED' })
        const body = c.req.valid('json')

        if (!deps.auth.verifyAccountSecret(accountId, body.currentSecret))
          throw new DetailedError('the current secret is incorrect', { statusCode: 401, code: 'CURRENT_PASSWORD_WRONG' })

        deps.auth.setAccountSecret(accountId, body.newSecret, { keepToken: identity.session?.token ?? null })

        // A secret that is not enforced protects nothing, so a first setup enables auth.
        if (!deps.panel.settings.control.auth.enabled)
          deps.panel.settings.updateControl({ auth: { enabled: true } })

        return c.json({ ok: true })
      },
    )

    .delete(
      '/auth/password',
      describeRoute({
        tags: ['auth'],
        summary: 'Turn authentication off (signed-in session required)',
        description: 'The accounts stay on disk — this switches the guard off, so the next start is unarmed until an account signs in again.',
        responses: { 200: { description: 'Disabled', content: jsonBody(okResponseSchema) }, 400: ERROR_RESPONSES[400], 401: ERROR_RESPONSES[401], 403: { description: 'A bearer credential may not turn authentication off' } },
      }),
      (c) => {
        // A token that could switch auth off and set a new secret would bypass the `currentSecret` requirement.
        requireOwner(c, deps, 'turning authentication off', `${invocation()} account disable-auth`)

        const exposure = checkExposure(deps.panel.settings.control, false)
        if (exposure.exposed) {
          throw new DetailedError('refusing to clear the password while the control panel is bound beyond loopback — set the bind back to local first', {
            statusCode: 400,
            code: 'EXPOSED_WITHOUT_PASSWORD',
          })
        }

        // A `target: "panel"` proxy route serves this panel publicly; its guard only runs on a route write.
        const proxyExposure = checkProxyExposure(deps.proxy.config, false, false, false, [deps.controlServer.endpoint.port, deps.panel.settings.control.port], deps.proxy.servedPanelHosts())
        if (proxyExposure !== null)
          throw new DetailedError(proxyExposure, { statusCode: 400, code: 'PROXY_EXPOSURE_BLOCKED' })

        // The accounts are kept, so switching auth back on needs no re-creation.
        deps.auth.logoutAll()
        deps.panel.settings.updateControl({ auth: { enabled: false } })
        return c.json({ ok: true })
      },
    )
}

/** A session whose account holds `admin`. Creating an account is a privilege escalation otherwise. */
function requireAdminSession(c: Context, deps: AppDeps, what: string): AuthIdentity {
  const identity = requireOwner(c, deps, what)
  if (identity.account === undefined)
    throw new DetailedError(`${what} needs an account with the \`admin\` scope`, { statusCode: 403, code: 'TOKEN_SCOPE' })
  return identity
}

function unknownAccount(id: string): DetailedError {
  return new DetailedError(`no account with the id "${id}"`, { statusCode: 404, code: 'UNKNOWN_ACCOUNT' })
}

/** A store refusal as the API answers it: only a duplicate id is a conflict. */
function accountFailure(error: unknown): unknown {
  if (error instanceof AccountError) {
    return error.code === 'ACCOUNT_EXISTS'
      ? new DetailedError(error.message, { statusCode: 409, code: 'ACCOUNT_EXISTS' })
      : new DetailedError(error.message, { statusCode: 400, code: 'INVALID_INPUT' })
  }
  return error
}

/**
 * Refuses a revoke (`after: null`) or a change that would lock the panel: the caller's own account,
 * the last account that can sign in, or the last enabled one holding `admin` (accounts could no
 * longer be managed from the panel).
 */
function assertKeepsAWayIn(deps: AppDeps, identity: AuthIdentity, id: string, after: { enabled: boolean, scopes: readonly string[] } | null): void {
  const removing = after === null || !after.enabled
  if (removing && identity.account?.id === id)
    throw new DetailedError('that is the account you are signed in as — sign in as another one to revoke or disable it', { statusCode: 400, code: 'CANNOT_REVOKE_SELF' })
  const others = deps.auth.listAccounts().filter(entry => entry.id !== id && entry.enabled)
  if (removing && others.length === 0)
    throw new DetailedError('that is the last account that can sign in — create another first, or the panel would have no way in', { statusCode: 400, code: 'LAST_ACCOUNT' })
  const keepsAdmin = after !== null && after.enabled && tokenAllows(after.scopes as never, 'admin')
  if (!keepsAdmin && !others.some(entry => tokenAllows(entry.scopes, 'admin')))
    throw new DetailedError('that is the last enabled account with `admin` — grant it to another first, or no one could manage accounts from the panel', { statusCode: 400, code: 'LAST_ADMIN' })
}
