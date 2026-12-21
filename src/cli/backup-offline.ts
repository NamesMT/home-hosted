import type { BackupService } from '#src/services/backups'
import fs from 'node:fs'
import path from 'node:path'
import { GlobalSettingsStore } from '#src/config/settings'
import { WorkspaceStore } from '#src/config/store'
import { WorkspaceRegistry } from '#src/config/workspaces'
import {
  globalSecretsPath as defaultGlobalSecretsPath,
  globalSettingsPath as defaultGlobalSettingsPath,
  hhDir as defaultHhDir,
  tlsDir as defaultTlsDir,
  workspacesPath as defaultWorkspacesPath,
  ensureStateDir,
} from '#src/helpers/paths'
import { entryStatePath, readEntryState, writeEntryState } from '#src/providers/entry-state'
import { HEARTBEAT_STALE_MS, inspectNanny, readNannyState, usesNannyProof } from '#src/providers/nanny'
import { buildBackupSources, BackupService as Service } from '#src/services/backups'

/**
 * A backup service for a host whose panel is not running, built through the same
 * `buildBackupSources` so an offline archive cannot differ from an online one. Running entries come
 * from `.state/*.json`: a persistent entry keeps running when the panel stops.
 */

function workspaceIds(registry: WorkspaceRegistry): Array<{ id: string, label: string }> {
  return registry.all().map(workspace => ({ id: workspace.id, label: workspace.label }))
}

/** Entries whose nanny is alive, from the state files. Every path comes from `hhDir`, never the module-level helpers. */
async function runningFromDisk(hhDir: string, ids: string[]): Promise<Array<{ workspaceId: string, serverId: string }>> {
  const running: Array<{ workspaceId: string, serverId: string }> = []
  for (const workspaceId of ids) {
    const stateDir = path.join(hhDir, workspaceId, '.state')
    let names: string[]
    try {
      names = fs.readdirSync(stateDir)
    }
    catch {
      continue
    }
    for (const name of names) {
      if (!name.endsWith('.json') || name.endsWith('.spec.json') || name.endsWith('.tmp'))
        continue
      const serverId = name.replace(/\.run\.json$|\.json$/, '')
      if (serverId.length === 0)
        continue
      const state = readNannyState(path.join(stateDir, name))
      if (state === null || state.serverId !== serverId || state.lastExit)
        continue
      // Never overwrite a possibly active application's data just because a probe timed out.
      const active = usesNannyProof(state)
        ? await inspectNanny(state, serverId, { statePath: path.join(stateDir, name) }) !== 'gone'
        : Date.now() - state.heartbeatAt <= HEARTBEAT_STALE_MS
      if (active)
        running.push({ workspaceId, serverId })
    }
  }
  return running
}

export interface OfflineBackup {
  service: BackupService
  workspaceIds: string[]
  runningNow: () => ReturnType<typeof runningFromDisk>
}

/**
 * `onRestored` is absent (nothing to reload); `ensureWorkspace` writes the registry
 * itself, so the next `up` picks up a restored workspace.
 */
export function createOfflineBackup(options: { hhDir?: string, settingsPath?: string } = {}): OfflineBackup {
  const hhDir = options.hhDir ?? defaultHhDir
  const settingsPath = options.settingsPath ?? defaultGlobalSettingsPath
  const registryPath = path.join(hhDir, path.basename(defaultWorkspacesPath))

  // Read-only: looking at a fresh home must not seed its config files.
  const settings = new GlobalSettingsStore(settingsPath)
  settings.load({ write: false })
  const registry = new WorkspaceRegistry(registryPath)
  registry.load({ write: false })

  const workspaces = workspaceIds(registry)
  const ids = workspaces.map(workspace => workspace.id)

  // The same paths the panel's own stores read.
  const loaded = workspaces.map((workspace) => {
    const dir = path.join(hhDir, workspace.id)
    const settingsPath = path.join(dir, 'settings.json')
    const serversPath = path.join(dir, 'servers.config.json')
    const jobsPath = path.join(dir, 'jobs.config.json')
    const secretsPath = path.join(dir, '.secrets.json')
    const store = new WorkspaceStore(workspace.id, settingsPath, serversPath)
    store.load({ write: false })
    return { id: workspace.id, label: workspace.label, settingsPath, serversPath, jobsPath, secretsPath, servers: store.servers }
  })

  const service = new Service({
    dataRoot: hhDir,
    getConfig: () => settings.backups,
    // Record the staged dump so the entry's next start loads it.
    onLoadPending: (workspaceId, serverId, dumpDir) => {
      // `entryStatePath` is the one spelling of this file.
      const dir = path.join(hhDir, workspaceId, '.state')
      ensureStateDir(dir)
      const statePath = entryStatePath(dir, serverId)
      // Through `readEntryState`/`writeEntryState`: a file missing required fields is rejected on read.
      const persisted = readEntryState(statePath)
      writeEntryState(statePath, {
        // `bootstrapDone: false`, or a restored blank host would skip its `runOnce` bootstrap.
        ...(persisted ?? { restarts: 0, bootstrapDone: false }),
        pendingLoad: dumpDir,
      })
    },
    ensureWorkspace: (input) => {
      if (registry.has(input.id))
        return
      registry.create(input)
    },
    getSources: () => buildBackupSources({
      globalSettingsPath: settings.path,
      globalSecretsPath: path.join(hhDir, path.basename(defaultGlobalSecretsPath)),
      tlsDir: path.join(hhDir, path.basename(defaultTlsDir)),
      registryPath,
      includePaths: settings.backups.includePaths,
      runningServers: () => runningFromDisk(hhDir, ids),
      workspaces: loaded,
    }),
  })

  return { service, workspaceIds: ids, runningNow: () => runningFromDisk(hhDir, ids) }
}
