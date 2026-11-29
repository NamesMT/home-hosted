import type { ChildProcess } from 'node:child_process'
import type { ActionReason, UNKNOWN_SERVER } from '#src/helpers/action-result'
import type { ComposeTarget } from '#src/providers/docker'
import type { SpawnInfo } from '#src/providers/identity'
import type { ControlEndpoint } from '#src/services/control-server'
import type { HistoryStore } from '#src/services/history'
import type { LogFiles } from '#src/services/log-files'
import type { NotificationReason, NotificationService } from '#src/services/notifications'
import type { HealthState, HistoryActor, LogStream, NannyExit, PortState, ProcessResources, ServerConfig, ServerStatus, ServerView } from '#src/shared/contracts'
import { entryStatePath, readEntryState } from '#src/providers/entry-state'
import { LogBuffer } from '#src/services/log-buffer'

export interface SupervisorOptions {
  workspaceId: string
  configPath: string
  /** Live listener info, mutated by the control server when it rebinds. */
  control: ControlEndpoint
  history: HistoryStore
  logFiles: LogFiles
  notifications: NotificationService
  /** Signals a state change; the panel owns and publishes the aggregate frame. */
  onStateChange: () => void
  nannyDir: string
  /** Declared secret names to values, read fresh each time so a value written elsewhere lands. */
  serverEnv?: (serverId: string) => Record<string, string>
  /** The stored secret names alone, for the per-frame view: no values copied. */
  serverEnvNames?: (serverId: string) => string[]
  /** Drops that id's stored secret values when the entry goes, so a re-created id inherits none. */
  forgetServerEnv?: (serverId: string) => void
  /** The other workspaces' running servers, so a port they hold is recognised as the panel's own. */
  siblingServers?: () => Promise<SiblingServer[]>
  /** When a schedule next comes due, asked of the scheduler; absent in a harness with no scheduler. */
  nextRunAt?: (schedule: string | undefined) => number | null
}

/** One run of a job, in flight. */
export interface JobRun {
  child: ChildProcess
  startedAt: number
  pid: number | null
  /** Set by `stop()`: the exit that follows is this run's end, not a failure. */
  cancelled: boolean
  done: Promise<JobOutcome>
}

export interface JobOutcome {
  /** `null` when a signal killed it (or a stop interrupted it), which is not an exit status. */
  exitCode: number | null
  signal: string | null
  durationMs: number
  /** A stop ended this run, so its non-zero status is not a failure to report. */
  cancelled: boolean
}

export interface StartResult {
  ok: boolean
  error?: string
  /** Why it was refused, when the API names the reason; `action-result.ts` maps it to the wire `code`. */
  reason?: ActionReason
  /** "No such entry" rather than a refusal; see `missingServer()`. */
  [UNKNOWN_SERVER]?: true
}

export interface SiblingServer {
  pid: number
  workspaceId: string
  serverId: string
}

/**
 * Everything a start needs, resolved once. `loggedArgs` is the argv *before* `${VAR}` expansion, so
 * a secret in an argument never reaches the log; `args` is what is spawned.
 */
export interface ResolvedSpawn extends SpawnInfo {
  env: Record<string, string>
  loggedArgs: string[]
}

export interface Entry {
  config: ServerConfig
  status: ServerStatus
  health: HealthState
  portState: PortState
  child: ChildProcess | null
  pid: number | null
  startedAt: number | null
  /** The last non-persistent child this panel spawned, the only trace of one that outlived a hard-killed panel. */
  lastChild: { pid: number, startedAt: number } | null
  exitCode: number | null
  exitSignal: string | null
  restarts: number
  /** Force restarts spent on the current unhealthy sequence, bounded by `restart.maxRetries`. */
  healthRestarts: number
  lastError: string | null
  nextRetryAt: number | null
  retryTimer: NodeJS.Timeout | null
  healthFailures: number
  unhealthySince: number | null
  /** A force restart whose outcome is still owed; the restart resets health, so it cannot be inferred. */
  pendingRestart: { cause: string } | null
  lastProbeAt: number
  lastOccupancyProbeAt: number
  probing: boolean
  /** The running process is a detached successor we adopted, not a child we spawned. */
  adopted: boolean
  /** Whether the current run is a nanny's, fixed when it begins: a save flipping `persistent` must not change how this run ends. */
  runPersistent: boolean | null
  /** The panel stopped this entry because it could not serve — not the operator. */
  stoppedByPanel: boolean
  /** How a persistent entry's child ended, read from its nanny's state file. */
  nannyExit: NannyExit | null
  /** A start is in flight (set synchronously, unlike `status`). */
  starting: boolean
  stopping: boolean
  /** Bumped by every stop and run end, so async work that awaited across one knows it is stale. */
  runToken: number
  /** The restart-relevant config this run started from (`null` while nothing runs). */
  startedFrom: Pick<ServerConfig, 'command' | 'args' | 'cwd' | 'env' | 'envFile' | 'secretEnv' | 'port' | 'bind' | 'persistent' | 'stop' | 'dataEnvs'> | null
  /** The start in flight, which a stop waits out once it has cancelled it. */
  startTask: Promise<StartResult> | null
  /** The stop in flight; a second stop joins it rather than running its own tail. */
  stopTask: Promise<StartResult> | null
  bootstrapChild: ChildProcess | null
  /** A deploy is running right now: a second one answers `DEPLOY_RUNNING`. */
  deploying: boolean
  /** The step's process, so a stop can kill its whole group. `null` between steps. */
  deployChild: ChildProcess | null
  deployLastAt: number | null
  deployLastOutcome: 'ok' | 'failed' | null
  deployLastError: string | null
  /** The job run in flight; kept apart from `child`/`pid` so no health or liveness path sees a finished run as a crash. */
  job: JobRun | null
  jobLastExitCode: number | null
  jobLastRunAt: number | null
  jobLastOverlapAt: number | null
  /** Who asked for the start in flight, recorded on its history event. */
  actor: HistoryActor
  /** Who asked for the stop in flight, or `null`; read and cleared by the exit it causes. */
  stopActor: HistoryActor | null
  /** The config dropped this entry: the stop that follows must not recreate its reclaimed logs or history. */
  removed: boolean
  bootstrapDone: boolean
  /** A staged dump this entry still has to load, run once its process is answering. */
  pendingLoad: string | null
  loadingPending: boolean
  logs: LogBuffer
  /** Lines this panel wrote into a persistent entry's log file, so the relay does not push them twice. */
  echoed: Set<string>
  responseMs: number | null
  resources: ProcessResources | null
  /** Whether `resources` is the summed containers (a compose entry) rather than the wrapper's tree. */
  resourcesFromContainers: boolean
  resourcesSampledAt: number
  /** The compose project this entry runs, detected once at start; `null` means "sample the process tree". */
  compose: ComposeTarget | null
  historyCache: { revision: number, at: number, summary: ServerView['history'] } | null
}

export interface SupervisorContext {
  readonly options: SupervisorOptions
  log: (entry: Entry, stream: LogStream, text: string) => void
  publishServer: (entry: Entry) => void
  persist: (entry: Entry) => void
  notify: (entry: Entry, reason: NotificationReason, detail: string) => void
}

export function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

export function createEntry(config: ServerConfig, nannyDir: string): Entry {
  // Persisted so a crash loop's budget and a surviving detached child outlive a panel restart.
  const persisted = readEntryState(entryStatePath(nannyDir, config.id))
  const lastPid = persisted?.lastPid ?? null
  return {
    config,
    status: 'stopped',
    health: config.health.enabled ? 'unknown' : 'disabled',
    portState: 'unknown',
    child: null,
    pid: null,
    startedAt: null,
    lastChild: !config.persistent && lastPid !== null ? { pid: lastPid, startedAt: persisted?.lastStartedAt ?? 0 } : null,
    exitCode: null,
    exitSignal: null,
    restarts: persisted?.restarts ?? 0,
    healthRestarts: persisted?.healthRestarts ?? 0,
    lastError: null,
    nextRetryAt: null,
    retryTimer: null,
    healthFailures: 0,
    unhealthySince: null,
    pendingRestart: null,
    lastProbeAt: 0,
    lastOccupancyProbeAt: 0,
    probing: false,
    adopted: false,
    runPersistent: null,
    stoppedByPanel: false,
    nannyExit: null,
    starting: false,
    stopping: false,
    runToken: 0,
    startTask: null,
    stopTask: null,
    bootstrapChild: null,
    actor: 'policy',
    stopActor: null,
    deploying: false,
    deployChild: null,
    deployLastAt: null,
    deployLastOutcome: null,
    deployLastError: null,
    job: null,
    jobLastExitCode: null,
    jobLastRunAt: null,
    jobLastOverlapAt: null,
    startedFrom: null,
    removed: false,
    bootstrapDone: persisted?.bootstrapDone ?? !config.bootstrap,
    pendingLoad: persisted?.pendingLoad ?? null,
    loadingPending: false,
    logs: new LogBuffer(config.logBufferLines),
    echoed: new Set(),
    responseMs: null,
    resources: null,
    resourcesFromContainers: false,
    resourcesSampledAt: 0,
    compose: null,
    historyCache: null,
  }
}

export function isActive(entry: Entry): boolean {
  // An adopted successor has no child of ours but is running; disabling it must still stop it.
  return entry.child !== null || entry.pid !== null || entry.adopted || entry.status === 'backoff'
}

/** Whether the run in progress (or, with none, the next one) is a persistent entry's. */
export function isPersistentRun(entry: Entry): boolean {
  return entry.runPersistent ?? entry.config.persistent
}
