import type { Context } from 'hono'
import type { AppDeps } from '#src/app'
import type { AuthIdentity } from '#src/services/auth'
import { DetailedError } from '@namesmt/utils'
import { invocation } from '#src/cli/io'
import { accessRefusal, guardIdentity, requestIdentity } from '#src/middleware/auth'

/**
 * The one rule for an operation a bearer credential must not perform (it could escalate past its
 * scopes, make itself permanent, or bypass `currentSecret`):
 *
 * - a signed-in session passes;
 * - a bearer token is `403 SESSION_REQUIRED`;
 * - an anonymous caller passes only where the auth guard already let it in — this machine, with
 *   authentication off or unarmed, which is as trusted as the CLI the refusal points to. Anywhere
 *   else it is the guard's own refusal (`401`).
 *
 * `hint` is the CLI command that does the same from the machine.
 */
export function requireSession(c: Context, deps: Pick<AppDeps, 'auth'>, what: string, hint = `${invocation()} account`): AuthIdentity {
  const identity = guardIdentity(c) ?? requestIdentity(c, deps.auth)
  if (identity.method === 'token')
    throw new DetailedError(`${what} needs a signed-in session, not a bearer credential — sign in at the panel, or run \`${hint}\` on the machine`, { statusCode: 403, code: 'SESSION_REQUIRED' })
  if (!identity.authenticated) {
    const refusal = accessRefusal(c, deps.auth, identity)
    if (refusal !== null)
      throw refusal
  }
  return identity
}
