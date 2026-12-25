import type { WorkspaceRuntime } from '#src/services/panel'
import type { ActionOrigin, DeployResponse } from '#src/shared/contracts'
import { DetailedError } from '@namesmt/utils'
import { unknownServerError } from '#src/helpers/action-result'

/** What `/_hh` and `/api` both do for a server's secrets and deploy, so the two channels cannot drift. */

/** Refuses secret names the entry's `secretEnv` does not list: declaring is the consent. */
export function requireDeclared(names: string[], secretEnv: readonly string[], owner: 'server' | 'job'): void {
  const undeclared = names.filter(name => !secretEnv.includes(name))
  if (undeclared.length === 0)
    return
  const one = undeclared.length === 1
  throw new DetailedError(
    `${undeclared.map(name => `"${name}"`).join(', ')} ${one ? 'is' : 'are'} not declared in this ${owner}'s secretEnv — add ${one ? 'the name' : 'the names'} to the ${owner === 'job' ? 'job' : 'entry'} first`,
    { statusCode: 400, code: 'INVALID_INPUT', detail: [{ path: 'set', message: `declare ${undeclared.join(', ')} in secretEnv` }] },
  )
}

/**
 * Writes a server's secret environment. A name the entry's `secretEnv` does not declare is refused,
 * so a stale value from a former entry of the same id never reaches a child. `set` merges over what
 * is stored, so `unset` and `set` in one call is a replace.
 */
export function writeServerSecrets(runtime: WorkspaceRuntime, id: string, body: { set?: Record<string, string>, unset?: string[] }): void {
  const entry = runtime.store.getServer(id)
  if (!entry)
    throw unknownServerError(id)

  const writing = Object.keys(body.set ?? {})
  requireDeclared(writing, entry.secretEnv, 'server')

  const clearing = body.unset ?? []
  if (clearing.length > 0)
    runtime.secrets.unsetServerEnv(id, clearing)
  if (writing.length > 0)
    runtime.secrets.setServerEnv(id, { ...runtime.secrets.serverEnv(id), ...body.set })
}

/**
 * A deploy as the API answers it. A failed step is an error whose code a script branches on; a refused
 * restart is not, because the steps did run: `restart` carries it. A step's output can hold what a log holds, so
 * only a caller that `readsLogs` of this server gets it.
 */
export async function deployAndWait(runtime: WorkspaceRuntime, id: string, origin: ActionOrigin, readsLogs: boolean): Promise<DeployResponse> {
  const result = await runtime.supervisor.deploy(id, origin)
  if (result.ok)
    return { ok: true, ...(result.restart === undefined ? {} : { restart: result.restart }) }
  const status = result.code === 'UNKNOWN_SERVER' ? 404 : result.code === 'NO_DEPLOY' ? 400 : 409
  const { output, ...step } = result.failure ?? {}
  throw new DetailedError(result.error ?? 'the deploy failed', {
    statusCode: status,
    code: result.code ?? 'DEPLOY_FAILED',
    ...(result.failure === undefined ? {} : { detail: { ...step, ...(readsLogs ? { output } : { outputHidden: true }) } }),
  })
}
