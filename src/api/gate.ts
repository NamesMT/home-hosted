import type { Context } from 'hono'
import type { AppDeps } from '#src/app'
import type { GateSecrets } from '#src/services/app-gate'
import type { ProxyRoute } from '#src/shared/contracts'
import { randomBytes } from 'node:crypto'
import { DetailedError } from '@namesmt/utils'
import { describeRoute } from 'hono-openapi'
import { refusedSignIn } from '#src/api/auth/$.routes'
import { parseCookies, serializeCookie } from '#src/helpers/cookies'
import { noRoute, toErrorBody } from '#src/helpers/error'
import { appFactory } from '#src/helpers/factory'
import { ERROR_RESPONSES, jsonBody } from '#src/helpers/openapi'
import { secretEqual } from '#src/helpers/secret-compare'
import { validate } from '#src/helpers/validator'
import { createBodyCeiling } from '#src/middleware/body-limit'
import { GATE_COOKIE, GATE_HEADERS, GATE_SIGN_IN_PATH, gateAccount, gateCookie, mayOpenApp } from '#src/services/app-gate'
import { escapeHtml, visitorPage } from '#src/services/visitor-page'
import { loginSchema, okResponseSchema } from '#src/shared/contracts'
import { routeHostKey } from '#src/shared/proxy-form'

interface Visit { route: ProxyRoute, host: string, client: string | null, isTls: boolean, secrets: GateSecrets }

/** The sign-in form, with its script beside it: nothing else may run on this page. */
function signInPage(host: string, nonce: string, refusal: string | null): string {
  const body = `  <p>${refusal === null ? 'Sign in with an account of this home-hosted panel.' : escapeHtml(refusal)}</p>
  <form>
    <label>Account <input name="id" autocomplete="username" autocapitalize="none" required autofocus></label>
    <label>Secret <input name="secret" type="password" autocomplete="current-password" required></label>
    <label hidden>Code from your authenticator app <input name="code" autocomplete="one-time-code"></label>
    <p role="alert" hidden></p>
    <button>Sign in</button>
  </form>
  <noscript><p>Signing in needs JavaScript.</p></noscript>
  <script nonce="${nonce}">
    const form = document.querySelector('form'), alert = document.querySelector('[role=alert]')
    form.addEventListener('submit', async (event) => {
      event.preventDefault()
      const button = form.querySelector('button')
      button.disabled = true
      alert.hidden = true
      try {
        const response = await fetch('${GATE_SIGN_IN_PATH}', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(Object.fromEntries(new FormData(form))) })
        if (response.ok)
          return location.reload()
        const { code, message } = await response.json()
        if (code === 'SECOND_STEP_REQUIRED') {
          form.code.parentElement.hidden = false
          form.code.focus()
        }
        alert.textContent = message
      }
      catch {
        alert.textContent = 'The panel did not answer. Try again.'
      }
      alert.hidden = false
      button.disabled = false
    })
  </script>`
  return visitorPage(`Sign in — ${escapeHtml(host)}`, `Sign in to open ${escapeHtml(host)}`, body)
}

/**
 * `/_gate`: what the proxy engine asks about a visitor of a guarded route. Only the engine is answered; to
 * anyone else these paths do not exist, so nobody can claim another address or hostname.
 */
export function createGateRoute(deps: AppDeps) {
  const visitOf = (c: Context): Visit => {
    const secrets = deps.proxy.gateSecrets()
    const route = deps.proxy.config.routes.find(entry => entry.id === c.req.header(GATE_HEADERS.route))
    if (!secretEqual(c.req.header(GATE_HEADERS.engine) ?? '', secrets.engine) || route === undefined)
      throw noRoute(c.req.method, c.req.path)
    return {
      route,
      host: routeHostKey(c.req.header(GATE_HEADERS.host) ?? ''),
      client: c.req.header(GATE_HEADERS.client) || null,
      isTls: c.req.header(GATE_HEADERS.scheme) === 'https',
      secrets,
    }
  }
  const setCookie = (c: Context, value: string, maxAgeMs: number, secure: boolean): void =>
    // `Lax`: a link to the app from elsewhere has to arrive signed in.
    c.header('Set-Cookie', serializeCookie(GATE_COOKIE, value, { maxAgeMs, secure, sameSite: 'Lax', httpOnly: true }))

  return appFactory.createApp()
    .use('*', async (c, next) => {
      // Before a body is looked at: a stranger's malformed one must not tell that the path exists.
      visitOf(c)
      await next()
      c.header('Cache-Control', 'no-store')
    })

    .get(
      '/check',
      describeRoute({
        tags: ['proxy'],
        summary: 'Whether this visitor may open a guarded route (the proxy engine only)',
        responses: { 204: { description: 'Signed in, and allowed' }, 401: { description: 'Not signed in: the sign-in page, for a browser' }, 403: { description: 'Signed in with an account that may not open this app' } },
      }),
      (c) => {
        const { route, host, secrets } = visitOf(c)
        const account = gateAccount(secrets.cookie, parseCookies(c.req.header('cookie'))[GATE_COOKIE], host, id => deps.secrets.account(id))
        if (account !== null && mayOpenApp(account, route))
          return c.body(null, 204)
        const status = account === null ? 401 : 403
        const refusal = account === null ? null : `The account "${account.id}" may not open this app. Sign in with another one.`
        if (!(c.req.header('accept') ?? '').includes('text/html'))
          throw new DetailedError(refusal ?? `sign in at https://${host} first`, { statusCode: status, code: status === 401 ? 'AUTH_REQUIRED' : 'TOKEN_SCOPE' })
        const nonce = randomBytes(16).toString('base64')
        c.header('Content-Security-Policy', `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'`)
        c.header('Referrer-Policy', 'no-referrer')
        return c.html(signInPage(host, nonce, refusal), status)
      },
    )

    .get(
      '/wake',
      describeRoute({
        tags: ['proxy'],
        summary: 'Start the sleeping server a visitor asked for (the proxy engine only)',
        responses: { 503: { description: 'On its way: a page that opens the app when it is up, or `Retry-After` for a program' } },
      }),
      (c) => {
        const { route, host } = visitOf(c)
        const isComing = route.target === 'server' && deps.panel.wake(route.workspace, route.server) === 'starting'
        c.header('Retry-After', isComing ? '2' : '30')
        if (!(c.req.header('accept') ?? '').includes('text/html'))
          // Answered, not thrown: a program that keeps asking would fill the panel's log.
          return c.json(toErrorBody(new DetailedError(isComing ? `${host} is starting` : `${host} did not start`, { statusCode: 503, code: 'SERVER_ASLEEP' })), 503)
        const name = escapeHtml(host)
        return c.html(isComing
          ? visitorPage(`Starting — ${name}`, `Starting ${name}`, '  <p>It was asleep. This page opens it as soon as it answers.</p>', '<meta http-equiv="refresh" content="2">')
          : visitorPage(`Not running — ${name}`, `${name} did not start`, '  <p>This page tries again in half a minute. Its owner can see why in home-hosted.</p>', '<meta http-equiv="refresh" content="30">'), 503)
      },
    )

    .post(
      '/sign-in',
      describeRoute({
        tags: ['proxy'],
        summary: 'Sign a visitor in to a guarded hostname (the proxy engine only)',
        responses: { 200: { description: 'Signed in', content: jsonBody(okResponseSchema) }, 400: ERROR_RESPONSES[400], 401: { description: 'Refused, as `POST /api/auth/login` does' }, 403: { description: 'Not an account that opens this app, or a request from another site' }, 429: { description: 'Too many failed attempts' } },
      }),
      createBodyCeiling(4096, 'the login request is too large', 'PAYLOAD_TOO_LARGE'),
      validate('json', loginSchema),
      (c) => {
        const { host, client, isTls, secrets } = visitOf(c)
        const origin = c.req.header('origin')
        if (origin !== undefined && (!URL.canParse(origin) || routeHostKey(new URL(origin).hostname) !== host))
          throw new DetailedError('cross-origin request rejected', { statusCode: 403, code: 'CROSS_ORIGIN' })
        const { id, secret, code } = c.req.valid('json')
        const outcome = deps.auth.verifyCredentials(id, secret, client, code, 'app')
        if (!outcome.ok)
          throw refusedSignIn(c, outcome)
        // Said only to someone with an account: a stranger must not learn it.
        if (deps.auth.usingDefaultPassword)
          throw new DetailedError('this panel still has its first-run secret, so it opens no app: its owner has to change that first', { statusCode: 403, code: 'TOKEN_SCOPE' })
        // The engine names one route of the hostname; `/check` then asks about the one being opened.
        if (!deps.proxy.config.routes.some(route => route.access?.signIn === true && routeHostKey(route.host) === host && mayOpenApp(outcome.account, route)))
          throw new DetailedError(`the account "${outcome.account.id}" opens no app at this address`, { statusCode: 403, code: 'TOKEN_SCOPE' })
        const { value, maxAgeMs } = gateCookie(secrets.cookie, outcome.account, host)
        setCookie(c, value, maxAgeMs, isTls)
        return c.json({ ok: true })
      },
    )

    .get(
      '/sign-out',
      describeRoute({
        tags: ['proxy'],
        summary: 'Sign a visitor out of a guarded hostname (the proxy engine only)',
        responses: { 200: { description: 'A page saying so' } },
      }),
      (c) => {
        const { isTls } = visitOf(c)
        setCookie(c, '', 0, isTls)
        return c.html(visitorPage('Signed out', 'You are signed out', '  <p><a href="/">Sign in again</a></p>'))
      },
    )
}
