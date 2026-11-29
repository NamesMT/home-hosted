import type { Context } from 'hono'
import type { AppDeps } from '#src/app'
import type { AuthIdentity } from '#src/services/auth'
import type { LoginRequest } from '#src/shared/contracts'
import { DetailedError } from '@namesmt/utils'
import { type } from 'arktype'
import { describeRoute } from 'hono-openapi'
import { invocation } from '#src/cli/io'
import { scopeCatalogue } from '#src/config/secrets'
import { secureCookieFor, serializeCookie } from '#src/helpers/cookies'
import { appFactory } from '#src/helpers/factory'
import { ERROR_RESPONSES, jsonBody } from '#src/helpers/openapi'
import { validate } from '#src/helpers/validator'
import { AUTH_REQUIRED_CODE, requestIdentity, SESSION_COOKIE } from '#src/middleware/auth'
import { createBodyCeiling } from '#src/middleware/body-limit'
import { requestIp } from '#src/middleware/loopback'
import { tokenAllows } from '#src/middleware/token-scope'
import { checkExposure, checkProxyExposure } from '#src/services/exposure'
import { accountCreatedBodySchema, accountCreateSchema, accountIdBodySchema, accountListSchema, accountPatchSchema, accountSecretSchema, loginSchema, okResponseSchema, sessionViewSchema } from '#src/shared/contracts'
import { lazy } from '#src/shared/lazy'
import { credentialOf } from '#src/shared/meta'
import { EXPOSED_PASSWORD_MIN_LENGTH, passwordLength } from '#src/shared/password-policy'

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
        return c.json(deps.auth.sessionView(identity.authenticated, credentialOf(identity, deps.auth.apiTokenHint)))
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
          401: { description: 'Wrong account id or secret, or locked out (see `Retry-After`)' },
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
          throw new DetailedError(outcome.error, { statusCode: outcome.status, code: 'LOGIN_FAILED' })
        }

        c.header('Set-Cookie', serializeCookie(SESSION_COOKIE, outcome.token, {
          maxAgeMs: outcome.maxAgeMs,
          secure: secureCookie(c, deps),
          sameSite: 'Strict',
          httpOnly: true,
        }))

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
            ...(body.secret === undefined ? {} : { secret: body.secret }),
          })
          deps.auth.notifyCredentialsChanged()
          return c.json({ account: created.account, secret: created.secret }, 201)
        }
        catch (error) {
          // The refusals a person fixes by typing something else, so they keep their own sentence.
          throw new DetailedError(error instanceof Error ? error.message : String(error), { statusCode: 409, code: 'ACCOUNT_EXISTS' })
        }
      },
    )

    .get(
      '/auth/accounts',
      describeRoute({
        tags: ['auth'],
        summary: 'Every account, without its secret (signed-in session required)',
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
        summary: 'Change an account\'s label, scopes, workspace limit or enabled flag (session required)',
        responses: { 200: { description: 'Updated', content: jsonBody(accountIdBodySchema) }, 400: ERROR_RESPONSES[400], 401: ERROR_RESPONSES[401], 403: { description: 'Needs a session and the `admin` scope' }, 404: ERROR_RESPONSES[404] },
      }),
      validate('param', accountIdParam),
      validate('json', accountPatchSchema),
      (c) => {
        requireAdminSession(c, deps, 'changing an account')
        const { id } = c.req.valid('param')
        const body = c.req.valid('json')
        const updated = deps.auth.updateAccount(id, body)
        if (updated === null)
          throw new DetailedError(`no account with the id "${id}"`, { statusCode: 404, code: 'UNKNOWN_ACCOUNT' })
        return c.json({ account: updated })
      },
    )

    .delete(
      '/auth/accounts/:id',
      describeRoute({
        tags: ['auth'],
        summary: 'Revoke an account, and end its sessions (signed-in session required)',
        description: 'Refused for the account that is asking, and for the last account that can sign in — either would lock the panel.',
        responses: { 200: { description: 'Revoked', content: jsonBody(okResponseSchema) }, 400: ERROR_RESPONSES[400], 401: ERROR_RESPONSES[401], 403: { description: 'Needs a session and the `admin` scope' }, 404: ERROR_RESPONSES[404] },
      }),
      validate('param', accountIdParam),
      (c) => {
        const identity = requireAdminSession(c, deps, 'revoking an account')
        const { id } = c.req.valid('param')
        // Revoking the credential you are using is a mistake, not an attack: say so and stop.
        if (identity.account?.id === id)
          throw new DetailedError('that is the account you are signed in as — sign in as another one to revoke it', { statusCode: 400, code: 'CANNOT_REVOKE_SELF' })
        const remaining = deps.auth.listAccounts().filter(entry => entry.id !== id && entry.enabled)
        if (remaining.length === 0)
          throw new DetailedError('that is the last account that can sign in — create another first, or the panel would have no way in', { statusCode: 400, code: 'LAST_ACCOUNT' })
        if (!deps.auth.revokeAccount(id))
          throw new DetailedError(`no account with the id "${id}"`, { statusCode: 404, code: 'UNKNOWN_ACCOUNT' })
        return c.json({ ok: true })
      },
    )

    /** Change your own secret. The current one is required, so a stolen cookie cannot take over for good. */
    .post(
      '/auth/accounts/me/secret',
      describeRoute({
        tags: ['auth'],
        summary: 'Set a new secret for the signed-in account (signed-in session required)',
        responses: { 200: { description: 'Updated', content: jsonBody(okResponseSchema) }, 400: ERROR_RESPONSES[400], 401: ERROR_RESPONSES[401], 403: { description: 'Needs a signed-in session (`SESSION_REQUIRED`)' } },
      }),
      validate('json', accountSecretSchema),
      (c) => {
        const identity = requireSession(c, deps, 'changing an account secret')
        const accountId = identity.account?.id
        if (accountId === undefined)
          throw new DetailedError('a session must belong to an account', { statusCode: 403, code: 'SESSION_REQUIRED' })
        const body = c.req.valid('json')

        if (body.currentSecret === undefined)
          throw new DetailedError('currentSecret is required to change an existing secret', { statusCode: 400, code: 'CURRENT_PASSWORD_REQUIRED' })
        if (!deps.auth.verifyAccountSecret(accountId, body.currentSecret))
          throw new DetailedError('the current secret is incorrect', { statusCode: 401, code: 'CURRENT_PASSWORD_WRONG' })

        // A secret too short for exposure would make an exposed panel refuse its next start.
        if (passwordLength(body.newSecret) < EXPOSED_PASSWORD_MIN_LENGTH) {
          const control = deps.panel.settings.control
          const reason = checkExposure({ ...control, host: deps.controlServer.endpoint.host }, true, false, true).blockedReason
            ?? checkExposure(control, true, false, true).blockedReason
            ?? checkProxyExposure(deps.proxy.config, control.auth.enabled, true, false, [deps.controlServer.endpoint.port, control.port], true)
          if (reason !== null)
            throw new DetailedError(reason, { statusCode: 400, code: 'PASSWORD_TOO_SHORT' })
        }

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
        const identity = requestIdentity(c, deps.auth)
        if (!identity.authenticated)
          throw new DetailedError('authentication required', { statusCode: 401, code: AUTH_REQUIRED_CODE })

        /**
         * A session, not a token: a token that could `DELETE` the password and then `POST` a new one would
         * bypass the `currentPassword` requirement.
         */
        if (identity.method !== 'cookie') {
          throw new DetailedError(`turning authentication off needs a signed-in session, not a bearer credential — sign in at the panel, or run \`${invocation()} account disable-auth\` on the machine`, {
            statusCode: 403,
            code: 'SESSION_REQUIRED',
          })
        }

        const exposure = checkExposure(deps.panel.settings.control, false)
        if (exposure.exposed) {
          throw new DetailedError('refusing to clear the password while the control panel is bound beyond loopback — set the bind back to local first', {
            statusCode: 400,
            code: 'EXPOSED_WITHOUT_PASSWORD',
          })
        }

        // A `target: "panel"` proxy route serves this panel publicly; its guard only runs on a route write.
        const proxyExposure = checkProxyExposure(deps.proxy.config, false, false, false, [deps.controlServer.endpoint.port, deps.panel.settings.control.port])
        if (proxyExposure !== null)
          throw new DetailedError(proxyExposure, { statusCode: 400, code: 'PROXY_EXPOSURE_BLOCKED' })

        // The accounts are kept, so switching auth back on needs no re-creation.
        deps.auth.logoutAll()
        deps.panel.settings.updateControl({ auth: { enabled: false } })
        return c.json({ ok: true })
      },
    )
}

/**
 * A signed-in session, not a bearer credential: a credential managing credentials could escalate
 * past its scopes or make itself permanent. Returns the identity.
 */
function requireSession(c: Context, deps: AppDeps, what: string): AuthIdentity {
  const identity = requestIdentity(c, deps.auth)
  if (!identity.authenticated)
    throw new DetailedError('authentication required', { statusCode: 401, code: AUTH_REQUIRED_CODE })
  if (identity.method !== 'cookie')
    throw new DetailedError(`${what} needs a signed-in session, not an API credential — sign in at the panel, or run \`${invocation()} account\` on the machine`, { statusCode: 403, code: 'SESSION_REQUIRED' })
  return identity
}

/** A session whose account holds `admin`. Creating an account is a privilege escalation otherwise. */
function requireAdminSession(c: Context, deps: AppDeps, what: string): AuthIdentity {
  const identity = requireSession(c, deps, what)
  if (identity.account === undefined || !tokenAllows(identity.account.scopes, 'admin'))
    throw new DetailedError(`${what} needs an account with the \`admin\` scope`, { statusCode: 403, code: 'TOKEN_SCOPE' })
  return identity
}
