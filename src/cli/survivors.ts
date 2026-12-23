import type { PersistentHandle } from '#src/providers/nanny-sweep'

/**
 * What a panel that is gone left running. It only reports: nothing here signals a process, and a pid
 * whose identity cannot be confirmed says so.
 */
export interface Survivor {
  workspaceId: string
  id: string
  pid: number
  persistent: boolean
  /** `false` when this platform or user cannot confirm the pid is still that server (always on Windows, for one that is not persistent). */
  verified: boolean
}

export async function findSurvivors(persistents: readonly PersistentHandle[]): Promise<Survivor[]> {
  const { hhDir } = await import('#src/helpers/paths')
  const { stateDirs } = await import('#src/providers/nanny-sweep')
  const { processCarriesServerId } = await import('#src/providers/proc')
  const { scanOrphans } = await import('#src/services/supervisor/records')

  const found: Survivor[] = persistents.map(handle => ({
    workspaceId: handle.workspaceId,
    id: handle.serverId,
    pid: handle.state.childPid ?? handle.state.nannyPid,
    persistent: true,
    verified: handle.unverified !== true,
  }))
  for (const { workspaceId, dir } of stateDirs(hhDir)) {
    // No panel owns anything now, so every recorded child still alive counts.
    for (const child of await scanOrphans(dir, () => false))
      found.push({ workspaceId, id: child.serverId, pid: child.pid, persistent: false, verified: await processCarriesServerId(child.pid, child.serverId) })
  }
  return found
}

export function survivorLabel(survivor: Survivor): string {
  return `${survivor.workspaceId}/${survivor.id} (pid ${survivor.pid}${survivor.verified ? '' : ', not confirmed'})`
}
