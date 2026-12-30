import type { AppDeps } from '#src/app'
import type { ActionReason } from '#src/helpers/action-result'
import type { DdnsFetch } from '#src/providers/ddns/types'
import type { ControlEndpoint } from '#src/services/control-server'
import type { PanelService, WorkspaceRuntime } from '#src/services/panel'
import type { AppState, Bind, DeployFailure, FreePortResult, HistoryActor, LogLine, ServerConfig, ServerView } from '#src/shared/contracts'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { type } from 'arktype'
import { Hono } from 'hono'
import { createRootApp } from '#src/app'
import { CONFIG_SCHEMA } from '#src/config/migrations'
import { SecretsStore } from '#src/config/secrets'
import { GlobalSettingsStore } from '#src/config/settings'
import { WorkspaceStore } from '#src/config/store'
import { WorkspaceError, WorkspaceRegistry } from '#src/config/workspaces'
import { missingServer } from '#src/helpers/action-result'
import { ddnsProvider } from '#src/providers/ddns'
import { AcmeChallengeService } from '#src/services/acme-challenge'
import { AuditLog } from '#src/services/audit-log'
import { AuthService } from '#src/services/auth'
import { BackupService } from '#src/services/backups'
import { DdnsService } from '#src/services/ddns'
import { EventHub } from '#src/services/events'
import { checkProxyExposure } from '#src/services/exposure'
import { HistoryStore } from '#src/services/history'
import { HostMonitor } from '#src/services/host-monitor'
import { JobsService } from '#src/services/jobs'
import { LogFiles } from '#src/services/log-files'
import { McpCallLog } from '#src/services/mcp-call-log'
import { NotificationService as Notifications } from '#src/services/notifications'
import { ProxyService } from '#src/services/proxy'
import { buildControlView, buildWorkspaceView } from '#src/services/state'
import { TlsStore } from '#src/services/tls'
import { UiService } from '#src/services/ui'
import { UsageRecorder } from '#src/services/usage'
import { serverViewSchema } from '#src/shared/contracts'

/**
 * The whole panel wired as `panel.ts` does, over stores in a temp dir the fixture chooses, with a fake supervisor.
 * A real `PanelService` would share one `.hh` across fixtures; the wrapper fakes the peer address.
 */

export interface FakeSupervisor {
  views: () => ServerView[]
  getState: () => AppState
  startAll: (options?: { autostartOnly?: boolean, actor?: HistoryActor }) => Promise<void>
  stopAll: (options?: { withPersistent?: boolean }) => Promise<void>
  start: (id: string) => Promise<{ ok: boolean, error?: string, reason?: ActionReason }>
  stop: (id: string, options?: { actor?: HistoryActor }) => Promise<{ ok: boolean, error?: string, reason?: ActionReason }>
  restart: (id: string) => Promise<{ ok: boolean, error?: string, reason?: ActionReason }>
  clearLogs: (id: string) => void
  logLines: (id: string, limit?: number) => LogLine[]
  freePort: (id: string) => Promise<FreePortResult>
  deploy: (id: string) => Promise<{ ok: boolean, restart?: { outcome: 'started' | 'refused' | 'skipped', error?: string }, error?: string, failure?: DeployFailure, code?: 'UNKNOWN_SERVER' | 'NO_DEPLOY' | 'DEPLOY_RUNNING' }>
  isDeploying: (id: string) => boolean
  noteHook: (id: string, text: string) => void
  noteRefusedHook: (id: string) => void
  orphans?: () => Array<{ serverId: string, pid: number, startedAt: number | null }>
  stopOrphan?: (id: string) => Promise<{ ok: boolean, error?: string, reason?: 'gone' | 'survivor' }>
  dispose: () => Promise<void>
}

export interface FixtureWorkspace {
  id: string
  label: string
  runtime: WorkspaceRuntime
  store: WorkspaceStore
  secrets: SecretsStore
  logFiles: LogFiles
  notifications: Notifications
  ddns: DdnsService
  supervisor: FakeSupervisor
}

export interface Fixture {
  app: Hono
  dir: string
  settings: GlobalSettingsStore
  registry: WorkspaceRegistry
  panel: PanelService
  defaultId: string
  workspaces: Map<string, FixtureWorkspace>
  store: WorkspaceStore
  secrets: SecretsStore
  auth: AuthService
  globalSecrets: SecretsStore
  logFiles: LogFiles
  backups: BackupService
  tls: TlsStore
  ui: UiService
  hub: EventHub
  notifications: Notifications
  ddns: DdnsService
  supervisor: FakeSupervisor
  proxy: ProxyService
  controlServer: { endpoint: ControlEndpoint, rebind: (next: { host: Bind, port: number }) => Promise<{ ok: boolean, error?: string }>, restart: () => Promise<{ ok: boolean, error?: string }> }
  shutdownCalls: () => number
  shutdownOptions: () => Array<{ withPersistent?: boolean } | undefined>
  serverViews: ServerView[]
  cleanup: () => Promise<void>
}

/** A server view the contract accepts; `makeView` asserts its own output so an omitted field fails here. */
export function makeView(id: string, overrides: Partial<ServerView> = {}): ServerView {
  const view = {
    id,
    workspaceId: 'default',
    config: { id, command: 'node', autostart: false, enabled: true, label: id, port: null, bind: 'local' } as ServerConfig,
    bindHost: '127.0.0.1',
    url: null,
    status: 'stopped',
    health: 'disabled',
    portState: 'unknown',
    pid: null,
    adopted: false,
    startedAt: null,
    exitCode: null,
    exitSignal: null,
    restarts: 0,
    maxRetries: 0,
    lastError: null,
    nextRetryAt: null,
    unhealthySince: null,
    bufferedLines: 0,
    history: {
      windowMs: 86_400_000,
      uptimeRatio: null,
      restarts: 0,
      crashes: 0,
      forcedRestarts: 0,
      lastCrashAt: null,
      lastExitAt: null,
      lastRuntimeMs: null,
      events: [],
    },
    responseMs: null,
    resources: null,
    ...overrides,
  } as ServerView

  const parsed = serverViewSchema(view)
  if (parsed instanceof type.errors)
    throw new Error(`makeView produced a view the contract rejects: ${parsed.summary}`)
  return view
}

export interface FixtureOptions {
  servers?: Record<string, unknown>[]
  workspaces?: Array<{ id: string, label?: string, servers?: Record<string, unknown>[] }>
  views?: ServerView[]
  workspaceViews?: Record<string, ServerView[]>
  /** Set a real password, which arms the auth guard. */
  password?: string
  ip?: string | null
  ddnsFetch?: DdnsFetch
}

function emptySupervisor(
  views: ServerView[] | (() => ServerView[]),
  lookup?: (id: string) => { deploy?: unknown } | undefined,
): FakeSupervisor {
  // A function when views depend on a live store, so a write shows on the next request.
  const current = typeof views === 'function' ? views : () => views
  return {
    views: () => current(),
    getState: () => ({}) as never,
    startAll: async () => {},
    stopAll: async () => {},
    // The real supervisor refuses an undeclared id here; a stub that always succeeds hides the 404 shape.
    start: async (id: string) => lookup?.(id) === undefined ? missingServer(id) : { ok: true },
    stop: async (id: string) => lookup?.(id) === undefined ? missingServer(id) : { ok: true },
    restart: async (id: string) => lookup?.(id) === undefined ? missingServer(id) : { ok: true },
    clearLogs: () => {},
    logLines: () => [],
    freePort: async () => ({ ok: true, port: null, terminated: [], forced: [], skipped: [], free: true }),
    /** Answers from the entry's config like the real supervisor: no `deploy` block is `NO_DEPLOY`. */
    deploy: async (id: string) => {
      const entry = lookup?.(id)
      if (entry === undefined) {
        // The route checks the store first, so reaching here means the fixture is wrong.
        return { ok: false, error: `unknown server "${id}"`, code: 'UNKNOWN_SERVER' as const }
      }
      if (entry.deploy === undefined || entry.deploy === null)
        return { ok: false, error: `server "${id}" has no deploy steps`, code: 'NO_DEPLOY' as const }
      return { ok: true, restart: { outcome: 'refused' as const, error: 'port 8080 is taken' } }
    },
    isDeploying: () => false,
    noteHook: () => {},
    noteRefusedHook: () => {},
    orphans: () => [],
    stopOrphan: async () => ({ ok: true }),
    dispose: async () => {},
  }
}

export async function makeFixture(options: FixtureOptions = {}): Promise<Fixture> {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'hh-api-'))
  const hhDir = path.join(dir, '.hh')
  const workspaceDir = (id: string) => path.join(hhDir, id)
  const workspaceSettingsFile = (id: string) => path.join(workspaceDir(id), 'settings.json')
  const workspaceServersFile = (id: string) => path.join(workspaceDir(id), 'servers.config.json')
  const workspaceSecretsFile = (id: string) => path.join(workspaceDir(id), '.secrets.json')
  fs.mkdirSync(hhDir, { recursive: true })

  const declarations = [
    { id: 'default', label: 'Default', servers: options.servers ?? [] },
    ...(options.workspaces ?? []).map(entry => ({ label: entry.label ?? entry.id, servers: [], ...entry })),
  ]
  for (const workspace of declarations)
    fs.mkdirSync(workspaceDir(workspace.id), { recursive: true })

  const registry = new WorkspaceRegistry(path.join(hhDir, 'workspaces.json'))
  fs.writeFileSync(registry.path, JSON.stringify({
    $schema: './workspaces.schema.json',
    workspaces: declarations.map(workspace => ({ id: workspace.id, label: workspace.label })),
  }, null, 2))
  registry.load()

  const settings = new GlobalSettingsStore(path.join(hhDir, 'settings.json'))
  settings.load()

  const globalSecrets = new SecretsStore(path.join(hhDir, '.control-secrets.json'), undefined, 'global')
  const auth = new AuthService(globalSecrets, () => settings.control.auth)
  if (options.password !== undefined)
    globalSecrets.createAccount({ id: 'default', label: 'default', scopes: ['read', 'lifecycle', 'config', 'admin'], secret: options.password })

  const tls = new TlsStore(path.join(hhDir, '.tls'))
  const hub = new EventHub()

  const makeWorkspace = (declaration: { id: string, label: string, servers: Record<string, unknown>[] }): FixtureWorkspace => {
    fs.mkdirSync(workspaceDir(declaration.id), { recursive: true })
    const serversFile = workspaceServersFile(declaration.id)
    // Stamped as the current schema: an unstamped file reads as the oldest shape and would be refused.
    fs.writeFileSync(serversFile, JSON.stringify({
      $schema: './servers.config.schema.json',
      meta: { writtenBy: 'test', schema: CONFIG_SCHEMA },
      servers: declaration.servers,
    }, null, 2))

    const store = new WorkspaceStore(declaration.id, workspaceSettingsFile(declaration.id), serversFile)
    store.load()

    const secrets = new SecretsStore(workspaceSecretsFile(declaration.id), undefined, 'workspace')
    const logFiles = new LogFiles(path.join(workspaceDir(declaration.id), '.logs'), () => store.logs)
    const notifications = new Notifications(secrets, () => store.notifications)
    const ddns = new DdnsService({
      getConfig: () => store.ddns,
      getCredentials: (accountId, provider) => secrets.getDdnsCredentials(accountId, provider)?.values ?? null,
      notifications,
      statePath: path.join(workspaceDir(declaration.id), '.state', 'ddns.json'),
      ...(options.ddnsFetch === undefined ? {} : { fetchImpl: options.ddnsFetch }),
    })

    const views = options.workspaceViews?.[declaration.id] ?? (declaration.id === 'default' ? options.views ?? [] : [])
    // Every view is backed by a declared entry: routes check ids against the store, so an undeclared view is unreachable.
    const declared = new Set(declaration.servers.map(server => server.id))
    const undeclared = views.filter(view => !declared.has(view.id))
    if (undeclared.length > 0) {
      declaration.servers.push(...undeclared.map(view => ({ id: view.id, command: 'node' })))
      fs.writeFileSync(serversFile, JSON.stringify({
        $schema: './servers.config.schema.json',
        meta: { writtenBy: 'test', schema: CONFIG_SCHEMA },
        servers: declaration.servers,
      }, null, 2))
      store.load()
    }
    const tagged = views.map(view => (view.workspaceId === undefined ? { ...view, workspaceId: declaration.id } : view))
    /** One identity, so a test's in-place edit survives. */
    let supervisorViews: ServerView[] = []
    /** Built once and shared: tests replace rows in place (`views().splice`), and a fresh array would drop that edit. */
    supervisorViews = tagged
    const supervisor = emptySupervisor(() => {
      for (const view of supervisorViews) {
        const names = secrets.serverEnvNames(view.id)
        if (names.length > 0)
          view.secretEnvSet = names
        else
          delete view.secretEnvSet
      }
      return supervisorViews
    }, id => store.getServer(id))

    const runtime: WorkspaceRuntime = {
      id: declaration.id,
      label: declaration.label,
      store,
      secrets,
      logFiles,
      history: new HistoryStore(path.join(workspaceDir(declaration.id), '.logs', 'history.json')),
      usage: new UsageRecorder(path.join(workspaceDir(declaration.id), '.state', 'usage')),
      notifications,
      ddns,
      supervisor: supervisor as unknown as WorkspaceRuntime['supervisor'],
      /** A real jobs service; its file is passed explicitly because `dataRoot` is resolved once at import. */
      jobs: new JobsService({
        workspaceId: declaration.id,
        file: path.join(workspaceDir(declaration.id), 'jobs.config.json'),
        logDir: path.join(workspaceDir(declaration.id), '.logs', 'jobs'),
        logs: () => store.logs,
        stateDir: path.join(workspaceDir(declaration.id), '.state', 'jobs'),
        secrets: { read: jobId => secrets.jobEnv(jobId), forget: jobId => secrets.forgetJobEnv(jobId) },
        watch: false,
      }),
      watches: [],
      logsDir: logFiles.directory,
      reportedConfigError: store.configError,
      view: () => buildWorkspaceView({
        id: declaration.id,
        label: runtime.label,
        store,
        logsDir: logFiles.directory,
        notifications,
        ddns,
        supervisor,
        jobs: runtime.jobs,
      }),
    }

    return { id: declaration.id, label: declaration.label, runtime, store, secrets, logFiles, notifications, ddns, supervisor }
  }

  const workspaces = new Map<string, FixtureWorkspace>(declarations.map((declaration) => {
    const created = makeWorkspace(declaration)
    return [created.id, created]
  }))
  const defaultWorkspace = workspaces.get('default')!
  const defaultViews = defaultWorkspace.supervisor.views()

  const hostMonitor = new HostMonitor(
    () => settings.host,
    (target: string) => target,
    [...workspaces.values()].map(workspace => workspace.notifications),
  )

  // The panel and the backups service reference each other; this lazy holder breaks the cycle.
  let panelApi: { backupSources: () => unknown } | undefined

  const backups = new BackupService({
    dataRoot: dir,
    getConfig: () => settings.backups,
    getSources: () => panelApi!.backupSources() as never,
    getSchedulePassword: () => globalSecrets.backupPassword,
  })

  const stockDir = path.join(dir, 'stock')
  fs.mkdirSync(stockDir, { recursive: true })
  fs.writeFileSync(path.join(stockDir, 'index.html'), '<!doctype html><title>stock</title>')
  const ui = new UiService({ dataRoot: dir, stockDir })

  const endpoint: ControlEndpoint = {
    host: 'local',
    port: 3999,
    bindHost: '127.0.0.1',
    url: 'http://127.0.0.1:3999',
    protocol: 'http',
  }

  /** The surface the routes use, backed by the real registry so `/api/workspaces` CRUD is really exercised. */
  const panel = {
    settings,
    workspaces: () => [...workspaces.values()].map(workspace => workspace.runtime),
    workspace: (id: string) => workspaces.get(id)?.runtime,
    defaultId: () => registry.defaultId,
    requireWorkspace(id?: string): WorkspaceRuntime {
      const resolved = id === undefined || id.length === 0 ? registry.defaultId : id
      const runtime = workspaces.get(resolved)?.runtime
      if (runtime === undefined)
        throw new WorkspaceError(`unknown workspace "${id ?? resolved}"`, 'UNKNOWN_WORKSPACE')
      return runtime
    },
    serverViews: (workspaceId?: string) => workspaceId === undefined
      ? [...workspaces.values()].flatMap(workspace => workspace.supervisor.views())
      : workspaces.get(workspaceId)?.supervisor.views() ?? [],
    getState: (): AppState => ({
      control: buildControlView(settings, auth, endpoint, tls),
      host: hostMonitor.view,
      backups: backups.view(),
      ui: ui.status(),
      workspaces: [...workspaces.values()].map(workspace => workspace.runtime.view()),
      projectDir: dir,
      dataRoot: dir,
      settingsPath: settings.path,
    }),
    create: (input: { id?: string, label?: string }) => {
      const workspace = registry.create(input)
      const created = makeWorkspace({ id: workspace.id, label: workspace.label, servers: [] })
      workspaces.set(workspace.id, created)
      return created.runtime.view()
    },
    rename: (id: string, label: string) => {
      const workspace = registry.rename(id, label)
      const existing = workspaces.get(id)
      if (existing === undefined)
        throw new WorkspaceError(`unknown workspace "${id}"`, 'UNKNOWN_WORKSPACE')
      existing.label = workspace.label
      existing.runtime.label = workspace.label
      return existing.runtime.view()
    },
    async remove(id: string) {
      const existing = workspaces.get(id)
      if (existing === undefined)
        throw new WorkspaceError(`unknown workspace "${id}"`, 'UNKNOWN_WORKSPACE')
      if (workspaces.size <= 1)
        throw new WorkspaceError('cannot remove the only workspace')

      for (const server of existing.store.servers) {
        try {
          await existing.supervisor.stop(server.id)
        }
        catch {
        }
      }
      await existing.supervisor.dispose()
      existing.logFiles.dispose()
      existing.ddns.dispose()
      workspaces.delete(id)

      const entry = registry.remove(id)
      fs.rmSync(workspaceDir(id), { recursive: true, force: true })
      return entry
    },
    registry,
    hub,
    reloadAll: () => {
      settings.load()
      for (const workspace of workspaces.values()) {
        workspace.store.load()
      }
    },
    startAll: async (ids: string[] = [...workspaces.keys()]) => {
      for (const id of ids)
        await workspaces.get(id)?.supervisor.startAll({ autostartOnly: true })
    },
    backupSources: () => ({
      globalSettingsPath: settings.path,
      globalSecretsPath: globalSecrets.path,
      tlsDir: tls.directory,
      registryPath: registry.path,
      includePaths: settings.backups.includePaths,
      workspaces: [...workspaces.values()].map(workspace => ({
        id: workspace.id,
        label: workspace.label,
        settingsPath: workspace.store.settingsPath,
        serversPath: workspace.store.path,
        // Passed explicitly: deriving the name here would capture a path this home does not use.
        jobsPath: workspace.runtime.jobs.path,
        secretsPath: workspace.secrets.path,
        servers: workspace.store.servers,
      })),
    }),
    dispose: async () => {
      for (const workspace of workspaces.values()) {
        await workspace.supervisor.dispose()
        workspace.logFiles.dispose()
        workspace.ddns.dispose()
      }
    },
  } as unknown as PanelService
  panelApi = panel

  const controlServer = {
    endpoint,
    rebind: async (_next: { host: Bind, port: number }) => ({ ok: true }),
    restart: async () => ({ ok: true }),
  }

  const proxy = new ProxyService({
    settings,
    binDir: path.join(hhDir, '.proxy', 'bin'),
    engineDir: path.join(hhDir, '.proxy', 'engine'),
    configPath: path.join(hhDir, '.proxy', 'engine', 'current.json'),
    previousConfigPath: path.join(hhDir, '.proxy', 'engine', 'previous.json'),
    stateDir: path.join(hhDir, '.proxy', 'state'),
    adminPath: path.join(hhDir, '.proxy', 'state', 'admin.json'),
    challengeAuthPath: path.join(hhDir, '.proxy', 'state', 'challenge.json'),
    gateSecretsPath: path.join(hhDir, '.proxy', 'state', 'gate.json'),
    logDir: path.join(hhDir, '.logs'),
    tlsDir: path.join(hhDir, '.proxy', 'tls'),
    control: () => endpoint,
    resolveServer: (workspace, id) => {
      const port = workspaces.get(workspace)?.runtime.store.getServer(id)?.port
      return port ? { url: `127.0.0.1:${port}`, message: null } : null
    },
    resolveDnsAccount: (workspaceId, accountId) => {
      const workspace = workspaces.get(workspaceId)
      if (workspace === undefined)
        return null
      const account = workspace.runtime.store.ddns.accounts.find(entry => entry.id === accountId)
      if (account === undefined)
        return null
      return { provider: account.provider, credentials: workspace.secrets.getDdnsCredentials(accountId, account.provider)?.values ?? null }
    },
    listDnsAccounts: () => [...workspaces.values()].flatMap(workspace => workspace.runtime.store.ddns.accounts.map((account) => {
      const provider = ddnsProvider(account.provider)
      return {
        workspace: workspace.id,
        account: account.id,
        provider: account.provider,
        label: account.label,
        writesTxt: provider?.challenge !== undefined,
        hasCredentials: workspace.secrets.getDdnsCredentials(account.id, account.provider) !== null,
      }
    })),
    defaultWorkspaceId: () => registry.defaultId,
    exposureBlocked: documentHosts => checkProxyExposure(settings.proxy, settings.control.auth.enabled, auth.passwordSet, auth.usingDefaultPassword, [], documentHosts),
    onStateChange: () => undefined,
  })

  let shutdowns = 0
  const shutdownAsked: Array<{ withPersistent?: boolean } | undefined> = []
  const deps = {
    panel,
    hub,
    auth,
    secrets: globalSecrets,
    controlServer,
    tls,
    backups,
    ui,
    proxy,
    challenge: new AcmeChallengeService({
      auth: () => (proxy.config.dns01.enabled ? proxy.challengeAuth() : null),
      accountFor: fqdn => proxy.challengeAccount(fqdn),
    }),
    runtimeToken: 'runtime-token',
    // A real log in the fixture's own home, so a test can read what a call recorded.
    audit: new AuditLog({ file: path.join(dir, '.hh', '.logs', 'audit.ndjson') }),
    mcpCalls: new McpCallLog({ file: path.join(dir, '.hh', '.logs', 'mcp-calls.ndjson'), onError: () => {} }),
    onShutdown: async (options?: { withPersistent?: boolean }) => {
      shutdowns += 1
      shutdownAsked.push(options)
    },
  } as unknown as AppDeps

  const root = createRootApp(deps)
  const app = new Hono()
    .use('*', async (c, next) => {
      (c.req.raw as { ip?: string | null }).ip = options.ip ?? '127.0.0.1'
      await next()
    })
    .route('/', root)

  return {
    app,
    dir,
    settings,
    registry,
    panel,
    defaultId: registry.defaultId,
    workspaces,
    store: defaultWorkspace.store,
    secrets: defaultWorkspace.secrets,
    globalSecrets,
    auth,
    logFiles: defaultWorkspace.logFiles,
    backups,
    tls,
    ui,
    hub,
    notifications: defaultWorkspace.notifications,
    ddns: defaultWorkspace.ddns,
    supervisor: defaultWorkspace.supervisor,
    proxy,
    controlServer,
    shutdownCalls: () => shutdowns,
    shutdownOptions: () => shutdownAsked,
    serverViews: defaultViews,
    cleanup: async () => {
      await panel.dispose()
      await fs.promises.rm(dir, { recursive: true, force: true })
    },
  }
}

export function jsonRequest(method: string, body?: unknown): RequestInit {
  return {
    method,
    ...(body === undefined
      ? {}
      : {
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }),
  }
}
