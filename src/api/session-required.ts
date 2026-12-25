import type { Context } from 'hono'
import type { AppDeps } from '#src/app'
import type { AuthIdentity } from '#src/services/auth'
import { DetailedError } from '@namesmt/utils'
import { invocation } from '#src/cli/io'
import { accessRefusal, guardIdentity, requestIdentity } from '#src/middleware/auth'
import { tokenAllows } from '#src/shared/api-scopes'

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
  const guarded = guardIdentity(c)
  // A session is looked up again: it may have ended while the request's body was still on its way.
  const identity = guarded === undefined || guarded.method === 'cookie' ? requestIdentity(c, deps.auth, { slide: false }) : guarded
  if (identity.method === 'token')
    throw new DetailedError(`${what} needs a signed-in session, not a bearer credential — sign in at the panel, or run \`${hint}\` on the machine`, { statusCode: 403, code: 'SESSION_REQUIRED' })
  if (!identity.authenticated) {
    const refusal = accessRefusal(c, deps.auth, identity)
    if (refusal !== null)
      throw refusal
  }
  return identity
}

/**
 * `requireSession`, and an account that signed in must hold `admin` for good: for what would hand over the panel on a
 * `config` route. No account means `requireSession` let this machine in, which is as trusted as the CLI.
 */
export function requireOwner(c: Context, deps: Pick<AppDeps, 'auth'>, what: string, hint?: string): AuthIdentity {
  const identity = requireSession(c, deps, what, hint)
  const { account } = identity
  if (account !== undefined && !tokenAllows(account.scopes, 'admin'))
    throw new DetailedError(`${what} needs an account with the \`admin\` scope`, { statusCode: 403, code: 'TOKEN_SCOPE', detail: { needed: 'admin', held: account.scopes } })
  // Each of these outlives the grant: an account made now, or script on the panel's own origin.
  if (account?.temporary?.scopes.includes('admin'))
    throw new DetailedError(`${what} needs an account that always has \`admin\` — this one has it only until ${new Date(account.temporary.until).toISOString()}`, { statusCode: 403, code: 'TOKEN_SCOPE', detail: { needed: 'admin', temporaryUntil: account.temporary.until } })
  return identity
}
