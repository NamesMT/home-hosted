import type { ResolvedGlobalConfig } from '#src/config/schema'
import type { GlobalSettingsStore } from '#src/config/settings'
import type { WorkspaceRegistry } from '#src/config/workspaces'
import type { AuthService } from '#src/services/auth'
import type { BackupService } from '#src/services/backups'
import type { BackupSources } from '#src/services/backups/sources'
import type { ControlEndpoint } from '#src/services/control-server'
import type { EventHub } from '#src/services/events'
import type { HostMonitor } from '#src/services/host-monitor'
import type { ProxyService } from '#src/services/proxy'
import type { TlsStore } from '#src/services/tls'
import type { UiService } from '#src/services/ui'
import type { UpdateCheckService } from '#src/services/update-check'
import type { Visits } from '#src/services/visits'
import type { AppState, DdnsAccount, ProxyDnsAccountView, ServerConfig, ServerView, Workspace, WorkspaceView } from '#src/shared/contracts'
import fs from 'node:fs'
import path from 'node:path'
import { SecretsStore } from '#src/config/secrets'
import { WorkspaceStore } from '#src/config/store'
import { WorkspaceError } from '#src/config/workspaces'
import { UNKNOWN_SERVER } from '#src/helpers/action-result'
import { rotateInPlace } from '#src/helpers/daemon-log'
import { logger } from '#src/helpers/logger'
import {
  daemonLogPath,
  dataRoot,
  ensureStateDir,
  projectDir,
  workspaceAlertHoldPath,
  workspaceDdnsStatePath,
  workspaceDir,
  workspaceHistoryPath,
  workspaceJobsLogsDir,
  workspaceLegacyDdnsStatePath,
  workspaceLogsDir,
  workspaceSecretsPath,
  workspaceServersPath,
  workspaceSettingsPath,
  workspaceStateDir,
  workspaceUsageDir,
} from '#src/helpers/paths'
import { appVersion } from '#src/helpers/version'
import { ddnsProvider } from '#src/providers/ddns'
import { splitHost } from '#src/providers/ddns/zone'
import { entryStatePath, readEntryState, writeEntryState } from '#src/providers/entry-state'
import { buildBackupSources } from '#src/services/backups/sources'
import { ConfigWatch } from '#src/services/config-watch'
import { DdnsService } from '#src/services/ddns'
import { checkExposure, checkProxyExposure } from '#src/services/exposure'
import { HistoryStore } from '#src/services/history'
import { JobsService } from '#src/services/jobs'
import { LogFiles } from '#src/services/log-files'
import { NotificationService } from '#src/services/notifications'
import { buildControlView, buildWorkspaceView } from '#src/services/state'
import { Supervisor } from '#src/services/supervisor'
import { UsageRecorder } from '#src/services/usage'
import { errorMessage } from '#src/shared/error-message'
import { needsAttention } from '#src/shared/server-attention'

/** Everything one workspace owns at runtime, plus the objects that watch it. */
export interface WorkspaceRuntime {
  id: string
  label: string
  store: WorkspaceStore
  secrets: SecretsStore
  logFiles: LogFiles
  history: HistoryStore
  usage: UsageRecorder
  notifications: NotificationService
  ddns: DdnsService
  supervisor: Supervisor
  jobs: JobsService
  watches: ConfigWatch[]
  logsDir: string
  /** The config error last written to the log, so a standing typo is reported once. */
  reportedConfigError: string | null
  view: () => WorkspaceView
}

export interface PanelServiceOptions {
  registry: WorkspaceRegistry
  settings: GlobalSettingsStore
  secrets: SecretsStore
  auth: AuthService
  tls: TlsStore
  backups: BackupService
  ui: UiService
  hostMonitor: HostMonitor
  /** Panel-wide alerts with a durable record (backups, certificates, access). */
  alerts?: Array<{ tick: (now: number) => unknown }>
  /** Wakes `onDemand` servers and stops idle ones. */
  visits?: Visits
  hub: EventHub
  updates: UpdateCheckService
  /** Read lazily: the listener is created after this service. */
  control: () => ControlEndpoint
  proxy: () => ProxyService | null
  /** `--no-autostart` still means "start nothing on your own", reloads included. */
  autostart: boolean
}

const LOG_ROTATE_INTERVAL_MS = 60 * 60 * 1000
const TICK_MS = 1000

/**
 * One runtime per workspace (store, secrets, logs, history, DDNS, supervisor, jobs) so nothing leaks
 * across workspaces, plus the aggregate state frame. Only panel-wide concerns stay here.
 */
export class PanelService {
  private readonly runtimes = new Map<string, WorkspaceRuntime>()
  /** Workspaces a `remove()` has reserved but not yet dropped, counted by the last-one check. */
  private readonly removing = new Set<string>()
  /** When the panel last checked its own log size: rotation is hourly, not per tick. */
  private lastLogRotateAt = 0
  private readonly timer: NodeJS.Timeout
  private disposed = false
  private ticking = false
  private lastStateSignature = ''
  private stateScheduled = false
  private readonly settingsWatch: ConfigWatch
  private reportedSettingsError: string | null

  constructor(private readonly options: PanelServiceOptions) {
    for (const workspace of this.options.registry.all())
      this.runtimes.set(workspace.id, this.createRuntime(workspace))

    // Config errors are reported by `runControlPlane`, which owns the startup refusal.

    this.reportedSettingsError = this.options.settings.configError
    this.settingsWatch = new ConfigWatch({
      file: this.options.settings.path,
      onChange: () => this.handleSettingsChange(),
      onError: error => logger.warn(`cannot watch ${path.basename(this.options.settings.path)}: ${errorMessage(error)}`),
    })
    this.settingsWatch.start()
    this.options.settings.onConflict(() => this.settingsWatch.check())

    // One tick at a time: a slow proxy sync (DNS, a port lookup, the admin post) must not be overtaken.
    this.timer = setInterval(() => {
      if (this.ticking)
        return
      this.ticking = true
      void this.tick()
        .catch((error: unknown) => logger.error('the panel tick failed', error))
        .finally(() => {
          this.ticking = false
        })
    }, TICK_MS)
    this.timer.unref()
  }

  get settings(): GlobalSettingsStore {
    return this.options.settings
  }

  get registry(): WorkspaceRegistry {
    return this.options.registry
  }

  get hub(): EventHub {
    return this.options.hub
  }

  workspaces(): WorkspaceRuntime[] {
    return [...this.runtimes.values()]
  }

  workspace(id: string): WorkspaceRuntime | undefined {
    return this.runtimes.get(id)
  }

  defaultId(): string {
    const preferred = this.options.registry.defaultId
    return this.runtimes.has(preferred) ? preferred : this.runtimes.values().next().value?.id ?? ''
  }

  requireWorkspace(id?: string): WorkspaceRuntime {
    const resolved = id === undefined || id.length === 0 ? this.defaultId() : id
    const runtime = this.runtimes.get(resolved)
    if (runtime === undefined)
      throw new WorkspaceError(`unknown workspace "${id ?? resolved}"`)
    // A workspace being removed takes no new work, or a start would outlive its deleted directory.
    if (this.removing.has(resolved))
      throw new WorkspaceError(`workspace "${resolved}" is being removed`, 'UNKNOWN_WORKSPACE')
    return runtime
  }

  findServer(workspaceId: string, serverId: string): { workspace: WorkspaceRuntime, config: ServerConfig } | null {
    const workspace = this.runtimes.get(workspaceId)
    if (workspace === undefined)
      return null
    const config = workspace.store.getServer(serverId)
    return config === undefined ? null : { workspace, config }
  }

  /** One workspace's DDNS account with credentials; the proxy references it rather than copying it. */
  findDnsAccount(workspaceId: string, accountId: string): { workspace: WorkspaceRuntime, account: DdnsAccount, credentials: Record<string, string> | null } | null {
    const workspace = this.runtimes.get(workspaceId)
    if (workspace === undefined)
      return null
    const account = workspace.store.ddns.accounts.find(entry => entry.id === accountId)
    if (account === undefined)
      return null
    return {
      workspace,
      account,
      credentials: workspace.secrets.getDdnsCredentials(accountId, account.provider)?.values ?? null,
    }
  }

  /** Every DNS account a proxy route may name (`<workspace>/<account>`), across every workspace. */
  listDnsAccounts(): ProxyDnsAccountView[] {
    const accounts: ProxyDnsAccountView[] = []
    for (const workspace of this.runtimes.values()) {
      for (const account of workspace.store.ddns.accounts) {
        const provider = ddnsProvider(account.provider)
        accounts.push({
          workspace: workspace.id,
          account: account.id,
          provider: account.provider,
          label: account.label,
          writesTxt: provider?.challenge !== undefined,
          hasCredentials: workspace.secrets.getDdnsCredentials(account.id, account.provider) !== null,
          zones: [...new Set(workspace.store.ddns.domains
            .filter(domain => domain.account === account.id)
            .map(domain => splitHost(domain.host, domain.zone).zone))],
        })
      }
    }
    return accounts
  }

  serverViews(workspaceId?: string): ServerView[] {
    if (workspaceId !== undefined)
      return this.runtimes.get(workspaceId)?.supervisor.views() ?? []
    return this.workspaces().flatMap(runtime => runtime.supervisor.views())
  }

  /**
   * The running servers of every other workspace, so a supervisor treats a sibling's process as
   * panel-owned rather than a stranger to signal. Read from live views: an adopted entry has no child record.
   */
  siblingServers(except: string): Array<{ pid: number, workspaceId: string, serverId: string }> {
    return this.workspaces()
      .filter(runtime => runtime.id !== except)
      .flatMap(runtime => runtime.supervisor.views()
        .filter(view => view.pid !== null)
        .map(view => ({ pid: view.pid!, workspaceId: runtime.id, serverId: view.id })))
  }

  getState(): AppState {
    const proxy = this.options.proxy()
    const update = this.options.updates.view
    return {
      control: buildControlView(this.options.settings, this.options.auth, this.options.control(), this.options.tls),
      host: this.options.hostMonitor.view,
      backups: this.options.backups.view(),
      ui: this.options.ui.status(),
      workspaces: this.workspaces().map(runtime => runtime.view()),
      ...(proxy === null ? {} : { proxy: proxy.view() }),
      projectDir,
      dataRoot,
      settingsPath: this.options.settings.path,
      version: appVersion(),
      ...(update === undefined ? {} : { update }),
      settingsError: this.options.settings.configError === null
        ? null
        : { message: this.options.settings.configError, path: this.options.settings.path },
    }
  }

  backupSources(): BackupSources {
    return buildBackupSources({
      globalSettingsPath: this.options.settings.path,
      globalSecretsPath: this.options.secrets.path,
      tlsDir: this.options.tls.directory,
      registryPath: this.options.registry.path,
      includePaths: this.options.settings.backups.includePaths,
      // Live state, so a restore can say whose data it replaced under a running process.
      runningServers: () => this.workspaces().flatMap(runtime =>
        runtime.supervisor.views()
          .filter(view => view.status === 'running')
          .map(view => ({ workspaceId: runtime.id, serverId: view.id })),
      ),
      workspaces: this.workspaces().map(runtime => ({
        id: runtime.id,
        label: runtime.label,
        // The runtime's own paths, never ones re-derived from the module constants.
        settingsPath: runtime.store.settingsPath,
        serversPath: runtime.store.path,
        jobsPath: runtime.jobs.path,
        secretsPath: runtime.secrets.path,
        servers: runtime.store.servers,
      })),
    })
  }

  create(input: { id?: string, label?: string }): WorkspaceView {
    const { workspace, runtime } = this.addWorkspace(input)
    logger.info(`workspace "${workspace.id}" created at ${workspaceDir(workspace.id)}`)
    this.scheduleState()
    return runtime.view()
  }

  /**
   * Registers and builds a workspace an archive brought, so a restore's files have an owner.
   * Idempotent; never touches an existing workspace.
   */
  ensureWorkspace(input: { id: string, label: string }): void {
    if (this.options.registry.has(input.id))
      return
    const { workspace, runtime } = this.addWorkspace(input)
    logger.info(`workspace "${workspace.id}" restored from an archive`)
    // `createRuntime` already loaded its files, so the following `reloadAll()` sees no new ids: start them here.
    this.startRestored(runtime, new Set())
    this.scheduleState()
  }

  rename(id: string, label: string): WorkspaceView {
    const workspace = this.options.registry.rename(id, label)
    const runtime = this.runtimes.get(id)
    if (runtime === undefined)
      throw new WorkspaceError(`unknown workspace "${id}"`)
    runtime.label = workspace.label
    this.scheduleState()
    return runtime.view()
  }

  /**
   * Stops every entry, persistent ones included (their nanny state is deleted with the directory),
   * then removes the workspace directory.
   */
  async remove(id: string): Promise<Workspace> {
    const runtime = this.runtimes.get(id)
    if (runtime === undefined)
      throw new WorkspaceError(`unknown workspace "${id}"`)
    if (this.removing.has(id))
      throw new WorkspaceError(`workspace "${id}" is already being removed`)
    // Reserved before the first await, so two concurrent removals cannot both pass the last-one check.
    if (this.runtimes.size - this.removing.size <= 1)
      throw new WorkspaceError('cannot remove the only workspace')
    this.removing.add(id)

    try {
      for (const server of runtime.store.servers) {
        let stopped: Awaited<ReturnType<typeof runtime.supervisor.stop>>
        try {
          stopped = await runtime.supervisor.stop(server.id)
        }
        catch (error) {
          stopped = { ok: false, error: errorMessage(error) }
        }
        // Anything a failed stop left running (a pid, a container) is findable only through the state
        // under `workspaceDir(id)`; deleting that would orphan it, so any failed stop refuses.
        if (!stopped.ok && stopped[UNKNOWN_SERVER] !== true)
          throw new WorkspaceError(`cannot remove "${id}": ${server.id} did not stop (${stopped.error ?? 'the stop failed'}) — stop it first; removing the workspace now would delete the only record that can find what is still running`)
      }

      // The registry first: a refusal there leaves the runtime, its watchers and its files intact.
      const entry = this.options.registry.remove(id)
      this.runtimes.delete(id)
      await Promise.all([runtime.supervisor.dispose({ withPersistent: true }), runtime.jobs.shutdown()])
      this.disposeRuntime(runtime)
      fs.rmSync(workspaceDir(id), { recursive: true, force: true })
      logger.info(`workspace "${id}" removed`)
      this.scheduleState()
      return entry
    }
    finally {
      this.removing.delete(id)
    }
  }

  /**
   * Record a dump a restore staged, so this entry's next start loads it. Persisted to the entry's
   * state file, which is the authority: the entry (or its runtime) may not exist yet, and a restart
   * in between must not lose the load.
   */
  stagePendingLoad(workspaceId: string, serverId: string, dumpDir: string): void {
    const stateDir = workspaceStateDir(workspaceId)
    // `writeEntryState` swallows failures, so a missing `.state/` would drop the load silently.
    ensureStateDir(stateDir)
    const statePath = entryStatePath(stateDir, serverId)
    writeEntryState(statePath, {
      ...(readEntryState(statePath) ?? { restarts: 0, bootstrapDone: false }),
      pendingLoad: dumpDir,
    })
    // And tell the supervisor, which kicks the load if the entry is already up.
    this.runtimes.get(workspaceId)?.supervisor.stagePendingLoad(serverId, dumpDir)
  }

  /**
   * Re-reads every workspace and the global settings, e.g. after a restore. Starts newly appeared
   * autostart entries itself: `store.load()` resets the watcher's baseline, so its poll never would.
   */
  reloadAll(): void {
    // Through the hand-edit guard, so restored settings that would newly expose the panel are refused.
    this.handleSettingsChange()
    for (const runtime of this.workspaces()) {
      const before = new Set(runtime.store.servers.map(server => server.id))
      runtime.store.load()
      runtime.jobs.reload()
      this.pruneLogs(runtime)
      this.reportWorkspaceErrors(runtime.id)
      this.startRestored(runtime, before)
    }
    this.scheduleState()
  }

  /** Applies a lowered `logs.keep` to the files already on disk, from every path that can lower it. */
  private pruneLogs(runtime: WorkspaceRuntime): void {
    try {
      runtime.logFiles.prune()
    }
    catch (error) {
      // A directory that cannot be listed is reported by the Logs page, not by a reload.
      logger.warn(`workspace "${runtime.id}": could not prune the log rotations: ${errorMessage(error)}`)
    }
  }

  /** Starts the autostart entries a reload just revealed, exactly as a hand edit would. */
  private startRestored(runtime: WorkspaceRuntime, before: Set<string>): void {
    if (!this.options.autostart)
      return
    for (const server of runtime.store.servers) {
      if (before.has(server.id) || !server.enabled || !server.autostart)
        continue
      void runtime.supervisor.start(server.id, { actor: 'boot' }).catch((error: unknown) => {
        logger.error(`could not start the restored server ${server.id}`, error)
      })
    }
  }

  /** Starts whatever the config marks autostart, across every workspace. Boot's own pass. */
  async startAll(workspaces: string[] = this.workspaces().map(runtime => runtime.id)): Promise<void> {
    for (const id of workspaces) {
      const runtime = this.runtimes.get(id)
      if (runtime === undefined)
        continue
      try {
        await runtime.supervisor.startAll({ autostartOnly: true, actor: 'boot' })
      }
      catch (error) {
        logger.error(`autostart failed for workspace "${id}"`, error)
      }
    }
  }

  /** `withPersistent` reaches every workspace's supervisor: a `down` is host-wide. */
  async dispose(options: { withPersistent?: boolean } = {}): Promise<void> {
    this.disposed = true
    clearInterval(this.timer)
    this.settingsWatch.dispose()
    this.options.backups.dispose()
    this.options.updates.dispose()
    await Promise.all(this.workspaces().flatMap(runtime => [runtime.supervisor.dispose(options), runtime.jobs.shutdown()]))
    for (const runtime of this.workspaces()) this.disposeRuntime(runtime)
  }

  // ------------------------------------------------------------------ internals

  /**
   * Registers a workspace only once its directory and runtime exist, so a failure cannot leave a
   * `workspaces.json` entry every later `up` dies on. A failure rolls back what this call made.
   */
  private addWorkspace(input: { id?: string, label?: string }): { workspace: Workspace, runtime: WorkspaceRuntime } {
    const workspace = this.options.registry.prepare(input)
    const dir = workspaceDir(workspace.id)
    const existed = fs.existsSync(dir)
    let runtime: WorkspaceRuntime | undefined
    try {
      runtime = this.createRuntime(workspace)
      this.options.registry.create(workspace)
    }
    catch (error) {
      if (runtime !== undefined) {
        void runtime.supervisor.dispose()
        this.disposeRuntime(runtime)
      }
      if (!existed)
        fs.rmSync(dir, { recursive: true, force: true })
      throw error
    }
    this.runtimes.set(workspace.id, runtime)
    return { workspace, runtime }
  }

  private createRuntime(workspace: Workspace): WorkspaceRuntime {
    const id = workspace.id
    ensureStateDir(workspaceDir(id))

    const store = new WorkspaceStore(id, workspaceSettingsPath(id), workspaceServersPath(id))
    store.load()
    store.writeJsonSchema()

    const secrets = new SecretsStore(workspaceSecretsPath(id), undefined, 'workspace')
    const logFiles = new LogFiles(workspaceLogsDir(id), () => store.logs)
    const history = new HistoryStore(workspaceHistoryPath(id))
    const usage = new UsageRecorder(workspaceUsageDir(id))
    // A file that did not load names no servers, which is not that there are none.
    if (store.configError === null)
      usage.keepOnly(new Set(store.servers.map(server => server.id)))
    const notifications = new NotificationService(secrets, () => store.notifications, () => this.runtimes.size > 1, {
      file: workspaceAlertHoldPath(id),
      needsAttention: serverId => this.runtimes.get(id)?.supervisor.views().some(server => server.id === serverId && needsAttention(server)) ?? true,
    })
    notifications.start()
    const ddns = new DdnsService({
      getConfig: () => store.ddns,
      getCredentials: (accountId, provider) => secrets.getDdnsCredentials(accountId, provider)?.values ?? null,
      notifications,
      statePath: workspaceDdnsStatePath(id),
      legacyStatePath: workspaceLegacyDdnsStatePath(id),
    })

    const supervisor = new Supervisor(store, this.options.hub, {
      workspaceId: id,
      configPath: store.path,
      control: this.options.control(),
      history,
      usage,
      logFiles,
      notifications,
      onStateChange: () => this.scheduleState(),
      nannyDir: workspaceStateDir(id),
      // Read at call time, so a workspace created later is still included.
      siblingServers: async () => this.siblingServers(id),
      // Read per spawn, so values written by the CLI or a restore apply without a restart.
      serverEnv: serverId => this.runtimes.get(id)?.secrets.serverEnv(serverId) ?? {},
      serverEnvNames: serverId => this.runtimes.get(id)?.secrets.serverEnvNames(serverId) ?? [],
      forgetServerSecrets: (serverId) => {
        const secrets = this.runtimes.get(id)?.secrets
        secrets?.forgetServerEnv(serverId)
        secrets?.setDeployHook(serverId, null)
      },
      hasDeployHook: serverId => this.runtimes.get(id)?.secrets.deployHook(serverId) != null,
    })

    const jobs = new JobsService({
      workspaceId: id,
      logDir: workspaceJobsLogsDir(id),
      logs: () => store.logs,
      onStateChange: () => this.scheduleState(),
      // A job's own map, not `serverEnv`: a job and a server may share an id.
      secrets: { read: jobId => secrets.jobEnv(jobId), forget: jobId => secrets.forgetJobEnv(jobId) },
      onRunFinished: (job, run) => {
        if (run.outcome !== 'failed' && run.outcome !== 'timeout' && run.outcome !== 'spawn-error')
          return
        // `job:` keeps a job apart from a server of the same id in the throttle and the webhook body.
        notifications.notify({
          workspaceId: id,
          serverId: `job:${job.id}`,
          label: job.label ?? job.id,
          reason: 'job-failed',
          detail: run.outcome === 'timeout'
            ? `run timed out after ${job.timeoutSeconds}s`
            : run.outcome === 'spawn-error'
              ? `run could not start: ${run.error ?? 'unknown error'}`
              : `run failed with ${run.signal === null ? `exit code ${run.exitCode ?? 'unknown'}` : `signal ${run.signal}`}`,
        })
      },
    })

    const runtime: WorkspaceRuntime = {
      id,
      label: workspace.label,
      store,
      secrets,
      logFiles,
      history,
      usage,
      notifications,
      ddns,
      supervisor,
      jobs,
      watches: [],
      logsDir: logFiles.directory,
      reportedConfigError: store.configError,
      view: () => buildWorkspaceView({
        id,
        label: runtime.label,
        store,
        logsDir: logFiles.directory,
        notifications,
        ddns,
        supervisor,
        jobs,
      }),
    }

    runtime.watches = [
      new ConfigWatch({ file: store.path, onChange: () => this.handleConfigChange(id), onError: error => logger.warn(`cannot watch ${path.basename(store.path)}: ${errorMessage(error)}`) }),
      new ConfigWatch({ file: store.settingsPath, onChange: () => this.handleConfigChange(id), onError: error => logger.warn(`cannot watch ${path.basename(store.settingsPath)}: ${errorMessage(error)}`) }),
    ]
    for (const watch of runtime.watches) watch.start()
    // A save refused because a file moved under it: reload now, so the retry builds on the edit.
    store.onConflict(() => {
      for (const watch of runtime.watches) watch.check()
    })

    return runtime
  }

  private disposeRuntime(runtime: WorkspaceRuntime): void {
    for (const watch of runtime.watches) watch.dispose()
    runtime.logFiles.dispose()
    runtime.history.dispose()
    runtime.usage.dispose()
    runtime.ddns.dispose()
    runtime.jobs.dispose()
    runtime.notifications.dispose()
  }

  private reportWorkspaceErrors(id: string): void {
    const runtime = this.runtimes.get(id)
    if (runtime === undefined)
      return
    if (runtime.store.configError !== null)
      logger.error(`workspace "${id}": ${runtime.store.configError} — keeping the config already running`)
    for (const warning of runtime.store.configWarnings) logger.warn(`workspace "${id}": ${warning}`)
  }

  /** A hand edit is picked up live; an unreadable one is reported and the running config kept. */
  private handleConfigChange(id: string): void {
    const runtime = this.runtimes.get(id)
    if (runtime === undefined)
      return

    const before = new Set(runtime.store.servers.map(server => server.id))
    const result = runtime.store.reloadFromDisk()

    // One line per change of state, not one per poll.
    const currentError = runtime.store.configError
    if (currentError !== runtime.reportedConfigError) {
      runtime.reportedConfigError = currentError
      if (currentError === null)
        logger.info(`workspace "${id}": the config is readable again`)
      else
        logger.error(`workspace "${id}": ${currentError} — keeping the config already running`)
    }

    if (!result.applied) {
      if (result.changed && currentError === null)
        logger.info(`workspace "${id}": the config changed, but not in a way that changes it`)
      this.scheduleState()
      return
    }

    this.pruneLogs(runtime)

    const added = runtime.store.servers.filter(server => !before.has(server.id))
    const removed = [...before].filter(serverId => !runtime.store.getServer(serverId))
    logger.info(`workspace "${id}" config reloaded — ${runtime.store.servers.length} server(s)${added.length === 0 ? '' : `, ${added.length} added`}${removed.length === 0 ? '' : `, ${removed.length} removed`}`)

    this.scheduleState()
    if (!this.options.autostart)
      return
    for (const server of added) {
      if (!server.enabled || !server.autostart)
        continue
      void runtime.supervisor.start(server.id).catch((error: unknown) => {
        logger.error(`could not start the added server ${server.id}`, error)
      })
    }
  }

  /**
   * A hand-edited `settings.json` is picked up live. Consumers read through getters, except a running
   * proxy engine, which holds its last config and is re-applied here.
   */
  private handleSettingsChange(): void {
    const settings = this.options.settings
    const proxyBefore = JSON.stringify(settings.proxy)
    const result = settings.reloadFromDisk(candidate => this.settingsRefusal(candidate))

    const currentError = settings.configError
    if (currentError !== this.reportedSettingsError) {
      this.reportedSettingsError = currentError
      if (currentError === null)
        logger.info(`${path.basename(settings.path)} is readable again`)
      else
        logger.error(`${currentError} — keeping the settings already running`)
    }
    if (result.applied)
      logger.info(`${path.basename(settings.path)} reloaded`)

    const proxy = this.options.proxy()
    if (result.applied && proxy !== null && JSON.stringify(settings.proxy) !== proxyBefore) {
      // Switched off: `status()` now reads "off", so it cannot decide whether the engine still runs.
      if (!settings.proxy.enabled) {
        void proxy.stopIfDisabled().catch((error: unknown) => {
          proxy.recordError(errorMessage(error))
          logger.warn(`proxy:    could not stop the engine after the proxy was switched off: ${errorMessage(error)}`)
        })
      }
      else if (proxy.status().state === 'running') {
        void proxy.apply().catch((error: unknown) => {
          proxy.recordError(errorMessage(error))
          logger.warn(`proxy:    could not apply the edited settings: ${errorMessage(error)}`)
        })
      }
    }
    this.scheduleState()
  }

  /**
   * The settings-write exposure rule, for a hand edit: refuses only a *new* exposure; one already in
   * force is the startup guard's to report.
   */
  private settingsRefusal(candidate: ResolvedGlobalConfig): string | null {
    const auth = this.options.auth
    const liveHost = this.options.control().host
    const blocked = (config: ResolvedGlobalConfig): string | null =>
      checkExposure({ ...config.control, host: liveHost }, auth.passwordSet, auth.usingDefaultPassword).blockedReason
      ?? checkProxyExposure(config.proxy, config.control.auth.enabled, auth.passwordSet, auth.usingDefaultPassword, [this.options.control().port, config.control.port], this.options.proxy()?.servedPanelHosts())
    const next = blocked(candidate)
    return next !== null && blocked(this.options.settings.config) === null ? next : null
  }

  private async tick(): Promise<void> {
    if (this.disposed)
      return
    const now = Date.now()
    await this.options.hostMonitor.tick(now)
    // Backups, the update check and DDNS are deliberately not awaited: a slow one must not hold up the frame.
    this.options.backups.tick(now)
    void this.options.updates.tick(now)
    // Not awaited either: a send waits on a chat or webhook API.
    for (const alerts of this.options.alerts ?? []) alerts.tick(now)
    void this.options.visits?.tick(now)
    for (const runtime of this.workspaces()) {
      runtime.ddns.tick(now)
      runtime.jobs.tick(now)
      runtime.usage.tick(now)
    }
    // `up` rotates only at start, which a long-running panel never reaches again.
    if (now - this.lastLogRotateAt >= LOG_ROTATE_INTERVAL_MS) {
      this.lastLogRotateAt = now
      // The daemon holds this file open for its stdout, so renaming it would move the writer too.
      rotateInPlace(daemonLogPath)
    }
    // A certificate arriving or expiring changes what the proxy serves; the store read is cached.
    const proxy = this.options.proxy()
    if (proxy !== null) {
      await proxy.sync().catch((error: unknown) => {
        logger.warn('the proxy certificate check failed', error)
      })
    }
    this.scheduleState()
  }

  /** A visitor waits for this server; see `Visits.wake`. */
  wake(workspaceId: string, serverId: string): ReturnType<Visits['wake']> {
    return this.options.visits?.wake(workspaceId, serverId) ?? 'unknown'
  }

  notifyStateChange(): void {
    this.scheduleState()
  }

  /** Coalesces every signal in a turn into at most one frame. */
  private scheduleState(): void {
    if (this.stateScheduled || this.disposed)
      return
    if (!this.options.hub.hasStateListeners) {
      this.lastStateSignature = ''
      return
    }
    this.stateScheduled = true
    setImmediate(() => {
      this.stateScheduled = false
      if (!this.disposed)
        this.publishState()
    })
  }

  private publishState(): void {
    // The last dashboard may have left before the coalesced callback ran.
    if (!this.options.hub.hasStateListeners) {
      this.lastStateSignature = ''
      return
    }
    const state = this.getState()
    const signature = stateSignature(state)
    if (signature === this.lastStateSignature)
      return
    this.lastStateSignature = signature
    this.options.hub.publish({ type: 'state', ts: Date.now(), state })
  }
}

/** A change key over the whole frame, never a hand-written field list that goes stale. */
function stateSignature(state: AppState): string {
  return JSON.stringify(state)
}
