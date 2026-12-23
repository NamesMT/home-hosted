import type { Context } from 'hono'
import type { ActionOrigin } from '#src/shared/contracts'
import { DetailedError } from '@namesmt/utils'
import { secretEqual } from '#src/helpers/secret-compare'
import { isLoopbackRequest } from '#src/middleware/loopback'
import { CLIENT_HEADER, clientLabel } from '#src/shared/client-label'

/**
 * Who a `/_hh` call is for. `run.json`'s token proves the owner of this machine's files, not a person: a
 * caller that names itself is an agent or a tool, and one that does not is taken for a person.
 */
export function localOrigin(c: Context): ActionOrigin {
  const client = clientLabel(c.req.header(CLIENT_HEADER))
  return { actor: client === undefined ? 'user' : 'agent', via: 'cli', ...(client === undefined ? {} : { client }) }
}

/** Shared by the CLI, the local MCP bridge and the optional detailed health response. */
export function localControlRefusal(c: Context, runtimeToken: string): 'INVALID_TOKEN' | 'NOT_LOOPBACK' | null {
  const token = c.req.header('x-home-hosted-token')
  if (token === undefined || !secretEqual(token, runtimeToken))
    return 'INVALID_TOKEN'
  return isLoopbackRequest(c) ? null : 'NOT_LOOPBACK'
}

/** Attach to each local operation before any query, parameter or body validation. */
export function requireLocalControl(runtimeToken: string, action: string) {
  return async (c: Context, next: () => Promise<void>): Promise<void> => {
    const code = localControlRefusal(c, runtimeToken)
    if (code !== null) {
      const message = code === 'INVALID_TOKEN' ? 'invalid token' : `only this machine may ${action}`
      throw new DetailedError(message, { statusCode: 403, code })
    }
    await next()
  }
}
