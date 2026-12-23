/**
 * The MCP server over HTTP (Streamable HTTP, answering with `application/json`, never a stream).
 *
 * - `POST /api/mcp`: for any MCP client with a panel credential. It sits behind the `/api` guards, so
 *   the caller is who the credential says, and `tools/list` offers only what its scopes allow.
 * - `POST /_hh/mcp`: for `home-hosted mcp`, the stdio bridge on this machine, authorised like every
 *   other `/_hh` call by `run.json`'s token over loopback. `x-home-hosted-mcp-scope` narrows it.
 *
 * A tool call is answered by the panel's own `/api` route, called in-process with the caller's
 * identity attached (`INTERNAL_IDENTITY`), so scopes, workspace limits, validation and history are
 * the API's own and cannot drift from it.
 */
import type { Context } from 'hono'
import type { AppDeps } from '#src/app'
import type { McpCallObservation } from '#src/mcp/protocol'
import type { McpApi } from '#src/mcp/tools'
import type { AuthIdentity } from '#src/services/auth'
import type { McpCallLog } from '#src/services/mcp-call-log'
import type { ApiTokenScope } from '#src/shared/api-scopes'
import type { ActionOrigin } from '#src/shared/contracts'
import { DetailedError } from '@namesmt/utils'
import { type } from 'arktype'
import { describeRoute } from 'hono-openapi'
import { appFactory } from '#src/helpers/factory'
import { ERROR_RESPONSES, jsonBody } from '#src/helpers/openapi'
import { appVersion } from '#src/helpers/version'
import { handleMcpMessage, headerMismatch, httpStatusFor, MCP_SCOPE_HEADER, mismatchResponse, parseErrorResponse, requestedVersion } from '#src/mcp/protocol'
import { McpApiError } from '#src/mcp/tools'
import { INTERNAL_FREE_PORT, INTERNAL_IDENTITY, INTERNAL_ORIGIN } from '#src/middleware/auth'
import { requireLocalControl } from '#src/middleware/local-control'
import { API_TOKEN_SCOPES } from '#src/shared/api-scopes'
import { CLIENT_HEADER, clientLabel } from '#src/shared/client-label'
import { lazy } from '#src/shared/lazy'
import { clientName } from '#src/shared/mcp-client-name'

/** How a caller reached the panel, as the call log records it. */
type McpVia = 'token' | 'cookie' | 'local' | 'unarmed'

/** How a route reaches the finished app, which does not exist yet while the routes are built. */
export interface AppSelf {
  request?: (path: string, init: RequestInit, env: Record<symbol, unknown>) => Response | Promise<Response>
}

/** One JSON-RPC answer; `result` and `error` are open, as the protocol defines them per method. */
const jsonRpcResponseSchema = lazy(() => type({
  'jsonrpc': '"2.0"',
  'id': 'string | number | null',
  'result?': 'object',
  'error?': type({ 'code': 'number', 'message': 'string', 'data?': 'unknown' }),
}))

const mcpDoc = {
  tags: ['mcp'],
  summary: 'Model Context Protocol (Streamable HTTP, JSON answers)',
  description: 'One JSON-RPC message per POST; a notification is answered `202` with no body. Tools: servers, logs, lifecycle, jobs. `tools/list` shows only what the credential\'s scopes allow; every call runs the matching `/api` route as the caller. Serves protocol 2026-07-28 (`server/discover`) and 2024-11-05 to 2025-11-25 (`initialize`).',
  responses: {
    200: { description: 'A JSON-RPC response', get content() { return jsonBody(jsonRpcResponseSchema) } },
    400: { description: 'A JSON-RPC error: an unsupported version (-32022), a header that disagrees with the body (-32020) or a malformed message' },
  },
}

/** The `/api` calls a tool makes, run in-process as `identity`. */
function selfApi(self: AppSelf, c: Context, identity: AuthIdentity, origin: ActionOrigin): McpApi {
  return {
    request: async (method, path, options = {}) => {
      if (self.request === undefined)
        throw new Error('the panel is still starting')
      const query = new URLSearchParams()
      for (const [key, value] of Object.entries(options.query ?? {})) {
        if (value !== undefined)
          query.set(key, String(value))
      }
      const search = query.size === 0 ? '' : `?${query.toString()}`
      const headers: Record<string, string> = { host: c.req.header('host') ?? '127.0.0.1' }
      if (options.body !== undefined)
        headers['content-type'] = 'application/json'
      const response = await self.request(`http://${headers.host}${path}${search}`, {
        method,
        headers,
        ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
      }, { [INTERNAL_IDENTITY]: identity, [INTERNAL_ORIGIN]: origin, [INTERNAL_FREE_PORT]: options.freePortBeforeStart })
      const text = await response.text()
      let body: unknown = null
      try {
        body = text.length === 0 ? null : JSON.parse(text)
      }
      catch {
        body = { message: text }
      }
      if (!response.ok) {
        const error = (body ?? {}) as { message?: string, code?: string, detail?: unknown }
        // A validation refusal names what failed only in `detail`; the model needs it to correct the call.
        const issues = Array.isArray(error.detail)
          ? error.detail.map(issue => (issue as { message?: unknown }).message).filter((text): text is string => typeof text === 'string').slice(0, 5)
          : []
        const message = error.message ?? `HTTP ${response.status}`
        throw new McpApiError(issues.length === 0 ? message : `${message}: ${issues.join('; ')}`, response.status, error.code)
      }
      return body
    },
  }
}

async function answer(c: Context, identity: AuthIdentity, scopes: readonly ApiTokenScope[] | null, self: AppSelf, calls: McpCallLog | undefined, via: McpVia): Promise<Response> {
  let message: unknown
  try {
    message = await c.req.json()
  }
  catch {
    return c.json(parseErrorResponse(), 400)
  }
  // `local-mcp` is a stand-in that carries the bridge's narrowed scopes, not an account anyone signed in with.
  const account = via === 'local' ? undefined : identity.account?.id
  const client = clientLabel(c.req.header(CLIENT_HEADER)) ?? clientLabel(clientName(message))
  const origin: ActionOrigin = {
    actor: 'agent',
    via: 'mcp',
    ...(account === undefined ? {} : { account }),
    ...(client === undefined ? {} : { client }),
  }
  // One message per POST (2025-06-18 on); an older client's batch is answered item by item.
  const batch = Array.isArray(message) ? message : null
  const context = {
    version: appVersion(),
    scopes,
    api: selfApi(self, c, identity, origin),
    // Who called, and how: the pieces a call log needs that only this layer knows.
    observe: (call: McpCallObservation) => calls?.append({
      via,
      ...(identity.account === undefined ? {} : { account: identity.account.id }),
      ...(client === undefined ? {} : { client }),
      ...call,
    }),
  }
  if (batch !== null) {
    const answers = (await Promise.all(batch.map(item => handleMcpMessage(item, context)))).filter(item => item !== null)
    return answers.length === 0 ? c.body(null, 202) : c.json(answers)
  }

  const record = (message ?? {}) as Record<string, unknown>
  const modern = requestedVersion(record) !== null
  const mismatch = headerMismatch(record, name => c.req.header(name))
  if (mismatch !== null)
    return c.json(mismatchResponse(record, mismatch), 400)
  const response = await handleMcpMessage(message, context)
  const status = httpStatusFor(response, modern)
  return response === null ? c.body(null, 202) : c.json(response, status as 200)
}

/** GET (a server stream) and DELETE (a session) do not exist on a stateless server. */
function notAllowed(c: Context): never {
  c.header('Allow', 'POST')
  throw new DetailedError('this MCP server answers POST only: it keeps no session and opens no stream', { statusCode: 405, code: 'METHOD_NOT_ALLOWED' })
}

/** `POST /api/mcp`, behind the `/api` guards. */
export function createMcpApiRoute(self: AppSelf, deps: Pick<AppDeps, 'mcpCalls'> = {}) {
  return appFactory.createApp()
    .post('/mcp', describeRoute(mcpDoc), async (c) => {
      const outer = (c.get as (key: string) => unknown)('identity') as AuthIdentity | undefined
      // The guard let this caller through. One it let through without a credential (authentication
      // off, on this machine) acts with every scope, exactly as it would on any other route.
      const identity: AuthIdentity = outer?.authenticated === true ? outer : { authenticated: true, method: 'token', session: null }
      // The call log records the channel: a session cookie is not a bearer credential, and with
      // authentication off nothing identified the caller at all.
      const via: McpVia = outer?.authenticated !== true ? 'unarmed' : outer.method === 'cookie' ? 'cookie' : 'token'
      return answer(c, identity, identity.account?.scopes ?? null, self, deps.mcpCalls, via)
    })
    .get('/mcp', describeRoute({ tags: ['mcp'], summary: 'Not offered: the MCP server opens no stream', responses: { 405: ERROR_RESPONSES[405] } }), c => notAllowed(c))
    .delete('/mcp', describeRoute({ tags: ['mcp'], summary: 'Not offered: the MCP server keeps no session', responses: { 405: ERROR_RESPONSES[405] } }), c => notAllowed(c))
}

/** `POST /_hh/mcp`, for the stdio bridge on this machine. */
export function createMcpLocalRoute(deps: Pick<AppDeps, 'runtimeToken' | 'mcpCalls'>, self: AppSelf) {
  return appFactory.createApp()
    .post('/mcp', requireLocalControl(deps.runtimeToken, 'use the local MCP channel'), describeRoute({ ...mcpDoc, summary: 'Model Context Protocol for the CLI\'s stdio bridge on this machine (run.json token, loopback)' }), async (c) => {
      const scopes = localScopes(c.req.header(MCP_SCOPE_HEADER))
      // The bridge is this machine's own channel: it runs as the CLI, not as an account.
      return answer(c, localIdentity(scopes), scopes, self, deps.mcpCalls, 'local')
    })
}

/** The scopes the bridge asked for; absent means every scope, like any other local CLI call. */
export function localScopes(header: string | undefined): ApiTokenScope[] | null {
  if (header === undefined)
    return null
  const asked = header.split(',').map(scope => scope.trim()).filter(scope => scope.length > 0)
  if (asked.length === 0)
    throw new DetailedError('the scope header needs at least one scope', { statusCode: 400, code: 'INVALID_INPUT' })
  const unknown = asked.filter(scope => !(API_TOKEN_SCOPES as readonly string[]).includes(scope))
  if (unknown.length > 0)
    throw new DetailedError(`unknown scope ${unknown.join(', ')}`, { statusCode: 400, code: 'INVALID_INPUT' })
  return asked as ApiTokenScope[]
}

/**
 * The identity a bridge call runs as: a token-like caller (history records it as an agent), with an
 * in-memory account only when the scopes are narrowed — the scope guard then enforces them.
 */
function localIdentity(scopes: ApiTokenScope[] | null): AuthIdentity {
  if (scopes === null)
    return { authenticated: true, method: 'token', session: null }
  const now = Date.now()
  return {
    authenticated: true,
    method: 'token',
    session: null,
    account: { id: 'local-mcp', label: 'home-hosted mcp', algo: 'sha256', hash: '', scopes, enabled: true, createdAt: now, updatedAt: now },
  }
}
