import type { GlobalSettingsStore } from '#src/config/settings'
import type { Reader } from '#src/helpers/workspace'
import type { AuthService } from '#src/services/auth'
import type { ControlEndpoint } from '#src/services/control-server'
import type { TlsStore } from '#src/services/tls'
import type { AppState, BackupCopy, BackupsView, ControlConfig, ControlView, DdnsStatus, DestinationStatusView, JobEntryView, LogsConfig, NotificationDefaults, NotificationView, ProxyView, ServerDefaults, ServerOrphan, ServerView, WorkspaceView } from '#src/shared/contracts'
import { lanAddress } from '#src/helpers/bind'
import { limitAllows } from '#src/helpers/workspace'
import { checkExposure } from '#src/services/exposure'

export interface WorkspaceViewSource {
  id: string
  label: string
  store: {
    path: string
    settingsPath: string
    configError: string | null
    configWarnings: string[]
    defaults: ServerDefaults
    logs: LogsConfig
  }
  logsDir: string
  notifications: { defaults: () => NotificationDefaults, destinations: () => DestinationStatusView[], quiet: () => Pick<NotificationView, 'quietHours' | 'held'> }
  ddns: { view: DdnsStatus }
  supervisor: { views: () => ServerView[], orphans?: () => ServerOrphan[] }
  /** Built from memory: the frame is assembled every second. */
  jobs?: { list: () => JobEntryView[], fileError: string | null }
}

/** Configured, live, security and TLS state merged here so the UI never has to reconcile them. */
export function buildControlView(
  settings: GlobalSettingsStore,
  auth: AuthService,
  control: ControlEndpoint,
  tls: TlsStore,
): ControlView {
  const config: ControlConfig = settings.control
  const exposure = checkExposure(config, auth.passwordSet, auth.usingDefaultPassword)

  return {
    label: config.label,
    port: config.port,
    host: config.host,
    bindHost: control.bindHost,
    lanAddress: lanAddress(),
    url: control.url,
    protocol: control.protocol,
    openBrowser: config.openBrowser,
    updateCheck: config.updateCheck,
    allowedHosts: config.allowedHosts,
    restartRequired: control.port !== config.port || control.host !== config.host,
    auth: {
      enabled: config.auth.enabled,
      passwordSet: auth.passwordSet,
      passwordUpdatedAt: auth.passwordUpdatedAt,
      apiTokenSet: auth.apiTokenSet,
      usingDefaultPassword: auth.usingDefaultPassword,
      exposed: exposure.exposed,
      blockedReason: exposure.blockedReason,
      sessionTtlMs: config.auth.sessionTtlMs,
      cookieSecure: config.auth.cookieSecure,
      trustProxy: config.auth.trustProxy,
      maxLoginAttempts: config.auth.maxLoginAttempts,
      lockoutMs: config.auth.lockoutMs,
    },
    tls: tls.status(config.tls.enabled),
  }
}

export function buildWorkspaceView(source: WorkspaceViewSource): WorkspaceView {
  const servers = source.supervisor.views()
  const jobsError = source.jobs?.fileError ?? null
  return {
    id: source.id,
    label: source.label,
    configPath: source.store.path,
    settingsPath: source.store.settingsPath,
    configError: source.store.configError,
    configWarnings: source.store.configWarnings,
    logsDir: source.logsDir,
    defaults: source.store.defaults,
    logs: source.store.logs,
    notifications: {
      defaults: source.notifications.defaults(),
      destinations: source.notifications.destinations(),
      ...source.notifications.quiet(),
    },
    ddns: source.ddns.view,
    serverCount: servers.length,
    runningCount: servers.filter(server => server.status === 'running').length,
    crashedCount: servers.filter(server => server.status === 'crashed').length,
    orphans: source.supervisor.orphans?.() ?? [],
    servers,
    ...(source.jobs === undefined ? {} : { jobs: source.jobs.list() }),
    ...(jobsError === null ? {} : { jobsError }),
  }
}

/**
 * The whole-panel snapshot, cut down to what a credential may read. The scope guard only checks
 * routes that name a workspace, and this one names none.
 */
export function narrowStateFor(state: AppState, { limit, isLimited, view }: Reader): AppState {
  if (!isLimited)
    return state
  const workspaces = state.workspaces
    .filter(workspace => limitAllows(limit, workspace.id))
    .map(workspace => ({ ...workspace, servers: workspace.servers.map(server => view(workspace.id, server)) }))
  return {
    ...state,
    workspaces,
    backups: narrowBackupsFor(state.backups, isLimited),
    ...(state.proxy === undefined ? {} : { proxy: narrowProxyFor(state.proxy, limit) }),
  }
}

/**
 * Archives span every workspace, so a limited account learns whether backups work, not how: the off-site
 * command, what it printed and what a dump hook printed belong to the whole panel.
 */
export function narrowBackupsFor(backups: BackupsView, isLimited: boolean): BackupsView {
  if (!isLimited)
    return backups
  const { offsite: _offsite, copies, scheduleError, ...rest } = backups
  const { reason: _reason, ...last } = copies?.last ?? {}
  return {
    ...rest,
    ...(copies === undefined
      ? {}
      : {
          copies: {
            ...copies,
            ...(copies.last === undefined ? {} : { last: last as BackupCopy }),
            ...(copies.failing === undefined ? {} : { failing: { ...copies.failing, reason: 'the copy failed' } }),
          },
        }),
    ...(scheduleError === undefined || scheduleError === null ? {} : { scheduleError: { ...scheduleError, message: 'the scheduled backup failed' } }),
  }
}

function routeAllowed(route: { workspace: string }, limit: string[]): boolean {
  // `panel` and `external` routes name no workspace, so there is nothing to narrow.
  return route.workspace.length === 0 || limitAllows(limit, route.workspace)
}

/**
 * The reverse-proxy view, cut down to the workspaces a credential may read. Both `routes` and
 * `config.routes` are filtered, or either one would still list every workspace's entries.
 */
export function narrowProxyFor(proxy: ProxyView, limit: string[] | null): ProxyView {
  if (limit === null)
    return proxy
  return {
    ...proxy,
    routes: proxy.routes.filter(view => routeAllowed(view.route, limit)),
    config: { ...proxy.config, routes: proxy.config.routes.filter(route => routeAllowed(route, limit)) },
    // The DNS-account picker is flattened across every workspace, so it lists them too.
    ...(proxy.dnsAccounts === undefined
      ? {}
      : { dnsAccounts: proxy.dnsAccounts.filter(account => limitAllows(limit, account.workspace)) }),
  }
}
