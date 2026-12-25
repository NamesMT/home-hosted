import type { Runtime } from '#src/helpers/daemon'

/**
 * How long a deploy's one request may take. The panel answers after the steps and the restart they
 * end in, so a fixed limit would give up on a build whose own `timeoutMs` allows more.
 */

/** Past what the entry allows: stopping the old process, and starting what it `dependsOn`. */
const MARGIN_MS = 600_000
/** Node cannot hold a longer timer. */
const MAX_TIMER_MS = 2 ** 31 - 1

export interface DeployLimitConfig {
  deploy?: { steps?: Array<{ timeoutMs?: number }>, undo?: Array<{ timeoutMs?: number }> } | null
  bootstrap?: { timeoutMs?: number } | null
  stop?: { graceMs?: number }
}

/** Never under the margin, so an entry that cannot be read keeps a usable limit. */
export function deployRequestTimeoutMs(config: DeployLimitConfig | undefined): number {
  const steps = [...config?.deploy?.steps ?? [], ...config?.deploy?.undo ?? []].reduce((sum, step) => sum + (step.timeoutMs ?? 0), 0)
  return Math.min(MAX_TIMER_MS, steps + (config?.stop?.graceMs ?? 0) + (config?.bootstrap?.timeoutMs ?? 0) + MARGIN_MS)
}

/** The limit for one entry, read from the panel that will run it. */
export async function deployLimitOf(runtime: Runtime, id: string, workspace?: string): Promise<number> {
  const { requestControl } = await import('#src/helpers/daemon')
  const where = workspace === undefined || workspace.length === 0 ? '' : `?workspace=${encodeURIComponent(workspace)}`
  const answer = await requestControl(runtime, `/_hh/servers/${encodeURIComponent(id)}${where}`, 15_000, 'GET')
  return deployRequestTimeoutMs(answer?.status === 200 ? (answer.body as { config?: DeployLimitConfig } | null)?.config : undefined)
}

/** The entry an MCP message deploys, or `null` for any other message. */
export function deployedByMcp(message: unknown): { id: string, workspace?: string } | null {
  const params = (message as { params?: { name?: unknown, arguments?: { id?: unknown, workspace?: unknown } } } | null)?.params
  if (params?.name !== 'deploy_server' || typeof params.arguments?.id !== 'string')
    return null
  const { id, workspace } = params.arguments
  return { id, ...(typeof workspace === 'string' ? { workspace } : {}) }
}
