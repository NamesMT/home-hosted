import type { ServerConfig } from '#src/shared/contracts'
import { readStateFile } from '#src/helpers/config-text'

/** What a backup reads and a restore writes back to: the live files, as the panel or the offline CLI names them. */

/** One workspace's state, as the backup and restore sides both read it. */
export interface BackupWorkspaceSource {
  id: string
  label: string
  settingsPath: string
  serversPath: string
  /** The workspace's `jobs.config.json`. */
  jobsPath: string
  secretsPath: string
  servers: ServerConfig[]
}

interface RunningEntry { workspaceId: string, serverId: string }

export interface BackupSources {
  globalSettingsPath: string
  globalSecretsPath: string
  tlsDir: string
  /**
   * The workspace registry. Never written back whole: a restore only creates the workspaces missing here.
   */
  registryPath: string
  /** Extra paths in every backup, in addition to each server's own. */
  includePaths: string[]
  workspaces: BackupWorkspaceSource[]
  /**
   * The servers running now, so a restore can name whose data it replaced under them. Optional.
   */
  runningServers?: () => RunningEntry[] | Promise<RunningEntry[]>
}

/**
 * What a backup captures. The one implementation, shared by the panel and the offline CLI so both
 * capture the same thing.
 */
export function buildBackupSources(input: {
  globalSettingsPath: string
  globalSecretsPath: string
  tlsDir: string
  registryPath: string
  includePaths: string[]
  workspaces: BackupWorkspaceSource[]
  runningServers?: BackupSources['runningServers']
}): BackupSources {
  return {
    globalSettingsPath: input.globalSettingsPath,
    globalSecretsPath: input.globalSecretsPath,
    tlsDir: input.tlsDir,
    registryPath: input.registryPath,
    includePaths: [...input.includePaths],
    ...(input.runningServers === undefined ? {} : { runningServers: input.runningServers }),
    // Paths are inputs, never re-derived: they must be the files the supervisor actually reads.
    workspaces: input.workspaces.map(workspace => ({
      id: workspace.id,
      label: workspace.label,
      settingsPath: workspace.settingsPath,
      serversPath: workspace.serversPath,
      jobsPath: workspace.jobsPath,
      secretsPath: workspace.secretsPath,
      servers: workspace.servers,
    })),
  }
}

/**
 * A state file's text, decoded by `readStateFile`: a BOM must not make a secrets file unparseable,
 * because that is what would let it fall through to a raw copy.
 */
export function readText(file: string): string | null {
  try {
    return readStateFile(file)
  }
  catch {
    return null
  }
}
