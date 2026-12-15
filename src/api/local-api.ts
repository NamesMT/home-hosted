/**
 * `/_hh/api/*`: the whole `/api`, for the CLI on this machine.
 *
 * A CLI command that changes what the API changes (`edit`, `rm`, `job add`, `workspace add`, …)
 * calls the API route itself, in-process, rather than a `/_hh` copy of it: the route's validation,
 * its refusals, its stop-before-remove and its history then apply exactly, and a new command cannot
 * drift from the route it mirrors. Authorised like every `/_hh` call — `run.json`'s token over
 * loopback — and run as the panel's own local caller, which is what that token already is.
 */
import type { Context } from 'hono'
import type { AppSelf } from '#src/api/mcp'
import type { AppDeps } from '#src/app'
import type { AuthIdentity } from '#src/services/auth'
import { DetailedError } from '@namesmt/utils'
import { describeRoute } from 'hono-openapi'
import { appFactory } from '#src/helpers/factory'
import { ERROR_RESPONSES } from '#src/helpers/openapi'
import { secretEqual } from '#src/helpers/secret-compare'
import { INTERNAL_IDENTITY } from '#src/middleware/auth'
import { isLoopbackRequest } from '#src/middleware/loopback'

/** The CLI on this machine: every scope, and recorded as a person's action, not an agent's. */
const LOCAL_CLI: AuthIdentity = { authenticated: true, method: null, session: null }

/** Headers that carry a credential or the channel's own key: the forwarded call never needs them. */
const DROPPED = new Set(['x-home-hosted-token', 'cookie', 'authorization', 'content-length'])

const doc = describeRoute({
  tags: ['panel'],
  summary: 'Any /api route, for the CLI on this machine (local token required)',
  description: 'Forwards to the `/api` route at the rest of the path, with its query, body and headers, as the panel\'s own local caller: that route\'s validation, refusals and answer apply unchanged.',
  responses: {
    200: { description: 'Whatever the forwarded route answers' },
    403: { description: 'Bad token, or not a local caller' },
    404: ERROR_RESPONSES[404],
  },
})

export function createLocalApiRoute(deps: Pick<AppDeps, 'runtimeToken'>, self: AppSelf) {
  const forward = async (c: Context): Promise<Response> => {
    const token = c.req.header('x-home-hosted-token')
    if (token === undefined || !secretEqual(token, deps.runtimeToken))
      throw new DetailedError('invalid token', { statusCode: 403, code: 'INVALID_TOKEN' })
    if (!isLoopbackRequest(c))
      throw new DetailedError('only this machine may use the local API channel', { statusCode: 403, code: 'NOT_LOOPBACK' })
    if (self.request === undefined)
      throw new Error('the panel is still starting')
    // The path the router matched (decoded as it decoded it), so `/%5Fhh/api/…` cannot misalign.
    const target = `${c.req.path.slice(c.req.path.indexOf('/api/'))}${new URL(c.req.url).search}`
    const headers = new Headers()
    for (const [name, value] of c.req.raw.headers) {
      if (!DROPPED.has(name.toLowerCase()))
        headers.set(name, value)
    }
    const method = c.req.method
    const body = method === 'GET' || method === 'HEAD' ? undefined : await c.req.arrayBuffer()
    const host = c.req.header('host') ?? '127.0.0.1'
    return await self.request(`http://${host}${target}`, {
      method,
      headers,
      ...(body === undefined || body.byteLength === 0 ? {} : { body }),
    }, { [INTERNAL_IDENTITY]: LOCAL_CLI })
  }
  return appFactory.createApp()
    .get('/api/*', doc, forward)
    .post('/api/*', doc, forward)
    .put('/api/*', doc, forward)
    .patch('/api/*', doc, forward)
    .delete('/api/*', doc, forward)
}
