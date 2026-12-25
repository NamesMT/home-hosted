import type { SecretValuesPatch } from '#src/config/entry-secrets'
import type { WorkspaceRuntime } from '#src/services/panel'
import type { ActionOrigin, DeployResponse } from '#src/shared/contracts'
import { DetailedError } from '@namesmt/utils'
import { serverSecretEntry, writeEntrySecrets } from '#src/config/entry-secrets'
import { unknownServerError } from '#src/helpers/action-result'
import { configFailure } from '#src/helpers/error'

/** What `/_hh` and `/api` both do for a server's secrets and deploy, so the two channels cannot drift. */

export function writeServerSecrets({ store, secrets }: Pick<WorkspaceRuntime, 'store' | 'secrets'>, id: string, body: SecretValuesPatch): void {
  if (!store.getServer(id))
    throw unknownServerError(id)
  try {
    writeEntrySecrets(serverSecretEntry(store, secrets, id), body)
  }
  catch (error) {
    throw configFailure(error, 'INVALID_SERVER')
  }
}

/**
 * A deploy as the API answers it. A failed step is an error whose code a script branches on; a refused
 * restart is not, because the steps did run: `restart` carries it. A step's output can hold what a log
 * holds; every scope that deploys may read those.
 */
export async function deployAndWait(runtime: WorkspaceRuntime, id: string, origin: ActionOrigin): Promise<DeployResponse> {
  const result = await runtime.supervisor.deploy(id, origin)
  if (result.ok)
    return { ok: true, ...(result.restart === undefined ? {} : { restart: result.restart }) }
  const status = result.code === 'UNKNOWN_SERVER' ? 404 : result.code === 'NO_DEPLOY' ? 400 : 409
  throw new DetailedError(result.error ?? 'the deploy failed', {
    statusCode: status,
    code: result.code ?? 'DEPLOY_FAILED',
    ...(result.failure === undefined ? {} : { detail: result.failure }),
  })
}
