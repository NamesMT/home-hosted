import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'

/**
 * Where home-hosted keeps everything it owns; `HHOSTED_HOME` overrides it. Under `dataRoot/.hh`: the
 * panel-wide state at the top level, and one directory per workspace.
 */
export function resolveDataRoot(): string {
  const override = process.env.HHOSTED_HOME
  if (override !== undefined && override.length > 0)
    return path.resolve(override)
  return path.join(os.homedir(), '.home-hosted')
}

export const dataRoot = resolveDataRoot()

/**
 * The directory home-hosted was started from; relative entry paths resolve against it.
 * `HHOSTED_PROJECT` pins it explicitly.
 */
function resolveProjectDir(): string {
  const override = process.env.HHOSTED_PROJECT
  if (override !== undefined && override.length > 0)
    return path.resolve(override)
  return process.cwd()
}

export const projectDir = resolveProjectDir()

export const hhDir = path.join(dataRoot, '.hh')

export const DEFAULT_WORKSPACE_ID = 'default'

/**
 * Creates `dir` (and its parents) for state this home owns, with `.hh` itself at `0700` whichever
 * command gets there first. A directory outside `.hh` is created as asked.
 */
export function ensureStateDir(dir: string = hhDir, mode?: number): void {
  const relative = path.relative(hhDir, dir)
  const inside = relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
  if (inside && !fs.existsSync(hhDir))
    fs.mkdirSync(hhDir, { recursive: true, mode: 0o700 })
  // `mode` is for directories whose contents are secret. A recursive `mkdirSync` with `mode` would
  // create the missing parents (`.hh` included) at the umask default.
  fs.mkdirSync(dir, mode === undefined ? { recursive: true } : { recursive: true, mode })
}

/**
 * A stable, non-reversible name for a state root, reported on `/healthz` to loopback callers so a CLI
 * can tell its own panel from another home's on the same port.
 */
export function homeFingerprint(root: string = dataRoot): string {
  let resolved = root
  try {
    resolved = fs.realpathSync(root)
  }
  catch {
  }
  return createHash('sha256').update(resolved).digest('hex').slice(0, 16)
}

// ---------------------------------------------------------------- global state

/** Panel-wide settings: listener, auth, TLS policy, host vitals, backups. */
export const globalSettingsPath = path.join(hhDir, 'settings.json')
/** The accounts and their secret hashes; written with mode 0600. */
export const globalSecretsPath = path.join(hhDir, '.control-secrets.json')
/** The shared account's credential (`account shared`), 0600. */
export const sharedCredentialPath = path.join(hhDir, '.shared-credential')
export const workspacesPath = path.join(hhDir, 'workspaces.json')
/** The `skills --dir` roots this home keeps current. */
export const agentSkillsPath = path.join(hhDir, 'agent-skills.json')
/** Uploaded TLS PEM pair (the key is written 0600). */
export const tlsDir = path.join(hhDir, '.tls')
/** The update check's last answer; read by `status`, written by the panel. */
export const updateCheckPath = path.join(hhDir, 'update-check.json')
export const daemonLogPath = path.join(hhDir, '.logs', 'home-hosted.log')

/** Who changed what: `src/services/audit-log.ts`. */
export const auditLogPath = path.join(hhDir, '.logs', 'audit.ndjson')
export const mcpCallLogPath = path.join(hhDir, '.logs', 'mcp-calls.ndjson')
/** Which panel alerts are standing, one file per kind, so a restart does not repeat them. */
export const alertsDir = path.join(hhDir, '.alerts')
export const runtimePath = path.join(hhDir, 'run.json')
/** The home of the panel that last started this one as its server. */
export const parentPanelPath = path.join(hhDir, 'parent-panel.json')
export const uiDir = path.join(hhDir, '.ui')

// ----------------------------------------------------------------- reverse proxy

const proxyDir = path.join(hhDir, '.proxy')
/** The engine binary the panel installed, plus the record of what it installed. */
export const proxyBinDir = path.join(proxyDir, 'bin')
/** The engine's own data and configuration directories, pinned away from `$HOME`. */
export const proxyEngineDir = path.join(proxyDir, 'engine')
export const proxyConfigPath = path.join(proxyEngineDir, 'current.json')
/** The last configuration that applied, kept so a rejected change can be reverted. */
export const proxyPreviousConfigPath = path.join(proxyEngineDir, 'previous.json')
export const proxyStateDir = path.join(proxyDir, 'state')
export const proxyAdminPath = path.join(proxyStateDir, 'admin.json')
/** The PEM pair a route with `tls: "manual"` serves. */
export const proxyTlsDir = path.join(proxyDir, 'tls')
/** What the engine shows when it asks who a visitor is, and the key that signs visitors' cookies, 0600. */
export const proxyGateSecretsPath = path.join(proxyStateDir, 'gate.json')
/** The credentials the engine presents to the panel's DNS-01 endpoint, 0600. */
export const proxyChallengeAuthPath = path.join(proxyStateDir, 'challenge.json')

// ------------------------------------------------------------- workspace state

export function workspaceDir(id: string): string {
  return path.join(hhDir, id)
}

export function workspaceSettingsPath(id: string): string {
  return path.join(workspaceDir(id), 'settings.json')
}

export function workspaceServersPath(id: string): string {
  return path.join(workspaceDir(id), 'servers.config.json')
}

/** A workspace's jobs: short-lived commands on cron schedules, kept apart from its servers. */
export function workspaceJobsPath(id: string): string {
  return path.join(workspaceDir(id), 'jobs.config.json')
}

/** Workspace secrets: Telegram bot token and DDNS credentials. Mode 0600. */
export function workspaceSecretsPath(id: string): string {
  return path.join(workspaceDir(id), '.secrets.json')
}

export function workspaceLogsDir(id: string): string {
  return path.join(workspaceDir(id), '.logs')
}

/**
 * A workspace's job logs, one file per job id. Its own directory: a job and a server may share an id,
 * and it keeps these out of `LogFiles.prune()`.
 */
export function workspaceJobsLogsDir(id: string): string {
  return path.join(workspaceLogsDir(id), 'jobs')
}

export function workspaceHistoryPath(id: string): string {
  return path.join(workspaceLogsDir(id), 'history.json')
}

/** Per-entry nanny state and spawn specs — how a persistent server survives a restart. */
export function workspaceStateDir(id: string): string {
  return path.join(workspaceDir(id), '.state')
}

/** CPU and memory history, one JSON Lines file per UTC day. */
export function workspaceUsageDir(id: string): string {
  return path.join(workspaceStateDir(id), 'usage')
}

/** The last address each DDNS target was confirmed to serve; the name no server id can produce (ids carry no `.`). */
export function workspaceDdnsStatePath(id: string): string {
  return path.join(workspaceStateDir(id), 'ddns.cache.json')
}

/** Snoozed servers and the alerts waiting for the end of quiet hours; no server id has a `.` either. */
export function workspaceAlertHoldPath(id: string): string {
  return path.join(workspaceStateDir(id), 'held.alerts.json')
}

/** Where releases before `ddns.cache.json` kept that cache, read once and then removed. */
export function workspaceLegacyDdnsStatePath(id: string): string {
  return path.join(workspaceStateDir(id), 'ddns.json')
}

// -------------------------------------------------------------------- legacy

/** Where a pre-workspace home kept its config and secrets; only used to refuse starting against one. */
export const legacy = {
  configPath: path.join(dataRoot, 'servers.config.json'),
  secretsPath: path.join(dataRoot, '.control-secrets.json'),
} as const

/** A pre-workspace layout that never crossed into `.hh` (`workspaces.json` means the layout is current). */
export function hasLegacyLayout(): boolean {
  if (fs.existsSync(workspacesPath))
    return false
  return fs.existsSync(legacy.configPath) || fs.existsSync(legacy.secretsPath)
}

/** Expands `~` and resolves relative paths against `base`, for config-declared paths. */
export function resolveUserPath(target: string, base = projectDir): string {
  let value = target
  if (value === '~')
    value = os.homedir()
  else if (value.startsWith('~/') || value.startsWith('~\\'))
    value = path.join(os.homedir(), value.slice(2))
  return path.isAbsolute(value) ? value : path.resolve(base, value)
}
