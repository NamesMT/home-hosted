import type { AppSelf } from '#src/api/mcp'
/**
 * `/_hh/api/*`: the whole `/api`, for the CLI on this machine.
 *
 * A CLI command that changes what the API changes (`edit`, `rm`, `job add`, `workspace add`, …)
 * calls the API route itself, in-process, rather than a `/_hh` copy of it: the route's validation,
 * its refusals, its stop-before-remove and its history then apply exactly, and a new command cannot
 * drift from the route it mirrors. Authorised like every `/_hh` call — `run.json`'s token over
 * loopback — and run as the panel's own local caller, which is what that token already is.
 */
import type { AppDeps } from '#src/app'
import type { AuthIdentity } from '#src/services/auth'
import { DetailedError } from '@namesmt/utils'
import { appFactory } from '#src/helpers/factory'
import { secretEqual } from '#src/helpers/secret-compare'
import { INTERNAL_IDENTITY } from '#src/middleware/auth'
import { isLoopbackRequest } from '#src/middleware/loopback'

/** The CLI on this machine: every scope, and recorded as a person's action, not an agent's. */
const LOCAL_CLI: AuthIdentity = { authenticated: true, method: null, session: null }

export function createLocalApiRoute(deps: Pick<AppDeps, 'runtimeToken'>, self: AppSelf) {
  return appFactory.createApp()
    .all('/api/*', async (c) => {
      const token = c.req.header('x-home-hosted-token')
      if (token === undefined || !secretEqual(token, deps.runtimeToken))
        throw new DetailedError('invalid token', { statusCode: 403, code: 'INVALID_TOKEN' })
      if (!isLoopbackRequest(c))
        throw new DetailedError('only this machine may use the local API channel', { statusCode: 403, code: 'NOT_LOOPBACK' })
      if (self.request === undefined)
        throw new Error('the panel is still starting')
      const url = new URL(c.req.url)
      const target = `${url.pathname.slice('/_hh'.length)}${url.search}`
      const method = c.req.method
      const body = method === 'GET' || method === 'HEAD' ? undefined : await c.req.text()
      const host = c.req.header('host') ?? '127.0.0.1'
      return await self.request(`http://${host}${target}`, {
        method,
        headers: { host, ...(body === undefined || body.length === 0 ? {} : { 'content-type': c.req.header('content-type') ?? 'application/json' }) },
        ...(body === undefined || body.length === 0 ? {} : { body }),
      }, { [INTERNAL_IDENTITY]: LOCAL_CLI })
    })
}
