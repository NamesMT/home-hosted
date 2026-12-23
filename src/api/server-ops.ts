import type { WorkspaceRuntime } from '#src/services/panel'
import type { ActionOrigin } from '#src/shared/contracts'
import { DetailedError } from '@namesmt/utils'
import { unknownServerError } from '#src/helpers/action-result'

/** What `/_hh` and `/api` both do for a server's secrets and deploy, so the two channels cannot drift. */

/**
 * Writes a server's secret environment. A name the entry's `secretEnv` does not declare is refused,
 * so a stale value from a former entry of the same id never reaches a child. `set` merges over what
 * is stored, so `unset` and `set` in one call is a replace.
 */
export function writeServerSecrets(runtime: WorkspaceRuntime, id: string, body: { set?: Record<string, string>, unset?: string[] }): void {
  const entry = runtime.store.getServer(id)
  if (!entry)
    throw unknownServerError(id)

  const declared = new Set(entry.secretEnv)
  const writing = Object.keys(body.set ?? {})
  const undeclared = writing.filter(name => !declared.has(name))
  if (undeclared.length > 0) {
    throw new DetailedError(
      `${undeclared.map(name => `"${name}"`).join(', ')} ${undeclared.length === 1 ? 'is' : 'are'} not declared in this server's secretEnv — add ${undeclared.length === 1 ? 'the name' : 'the names'} to the entry first`,
      { statusCode: 400, code: 'INVALID_INPUT', detail: [{ path: 'set', message: `declare ${undeclared.join(', ')} in secretEnv` }] },
    )
  }

  const clearing = body.unset ?? []
  if (clearing.length > 0)
    runtime.secrets.unsetServerEnv(id, clearing)
  if (writing.length > 0)
    runtime.secrets.setServerEnv(id, { ...runtime.secrets.serverEnv(id), ...body.set })
}

/** A failed deploy as the API answers it: each refusal names itself, so a script branches on the code. */
export async function deployAndWait(runtime: WorkspaceRuntime, id: string, origin: ActionOrigin): Promise<void> {
  const result = await runtime.supervisor.deploy(id, origin)
  if (result.ok)
    return
  const status = result.code === 'UNKNOWN_SERVER' ? 404 : result.code === 'NO_DEPLOY' ? 400 : 409
  throw new DetailedError(result.error ?? 'the deploy failed', { statusCode: status, code: result.code ?? 'DEPLOY_FAILED' })
}
