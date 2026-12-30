import type { AppType } from '#src/app'
import type { Runtime } from '#src/helpers/daemon'
import type { AnnounceOutcome, NotificationEvent } from '#src/services/notifications'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { createRootApp } from '#src/app'
import { invocation } from '#src/cli/io'
import { ensureLayout } from '#src/config/layout'
import { runtimeSchema } from '#src/config/schema'
import { generateInitialPassword, SecretsStore } from '#src/config/secrets'
import { GlobalSettingsStore } from '#src/config/settings'
import { WorkspaceStore } from '#src/config/store'
import { WorkspaceRegistry } from '#src/config/workspaces'
import { writeFileAtomic } from '#src/helpers/atomic'
import { dialHost } from '#src/helpers/bind'
import { readStateFile } from '#src/helpers/config-text'
import { clearRuntime, newToken, readRuntime, runtimeIsAlive, runtimeIsGone, writeRuntime } from '#src/helpers/daemon'
import { registerPanel } from '#src/helpers/discovery'
import { logger } from '#src/helpers/logger'
import { openBrowser } from '#src/helpers/open'
import {
  alertsDir,
  auditLogPath,
  daemonLogPath,
  dataRoot,
  ensureStateDir,
  globalSecretsPath,
  hhDir,
  mcpCallLogPath,
  parentPanelPath,
  projectDir,
  proxyAdminPath,
  proxyBinDir,
  proxyConfigPath,
  proxyEngineDir,
  proxyPreviousConfigPath,
  proxyStateDir,
  proxyTlsDir,
  resolveUserPath,
  tlsDir,
  updateCheckPath,
  workspaceServersPath,
  workspaceSettingsPath,
} from '#src/helpers/paths'
import { resolveTemplate } from '#src/helpers/template'
import { appVersion, packageRoot } from '#src/helpers/version'
import { isPortFree, listPortHolders } from '#src/providers/port'
import { AccessAlerts } from '#src/services/access-alerts'
import { AcmeChallengeService } from '#src/services/acme-challenge'
import { AuditLog } from '#src/services/audit-log'
import { AuthService } from '#src/services/auth'
import { BackupAlerts } from '#src/services/backup-alerts'
import { BackupService } from '#src/services/backups'
import { sweepStaging } from '#src/services/backups/retention'
import { CertificateAlerts, panelCertificate } from '#src/services/certificate-alerts'
import { ControlServer, probeUrlFor } from '#src/services/control-server'
import { EventHub } from '#src/services/events'
import { checkExposure, checkProxyExposure, proxyTrustWarning } from '#src/services/exposure'
import { HostMonitor } from '#src/services/host-monitor'
import { McpCallLog } from '#src/services/mcp-call-log'
import { PanelService } from '#src/services/panel'
import { ProxyService } from '#src/services/proxy'
import { announceAll } from '#src/services/standing-alerts'
import { TlsStore } from '#src/services/tls'
import { UiService } from '#src/services/ui'
import { autoUpdateOfficialUi } from '#src/services/ui-update'
import { UpdateCheckService } from '#src/services/update-check'
import { Visits, waitsForVisit } from '#src/services/visits'
import { parseBind } from '#src/shared/contracts'
import { errorMessage } from '#src/shared/error-message'

export interface ControlPlaneOptions {
  entry: string
  /** One-off overrides, persisted only after every guard below passes. */
  port?: number
  host?: string
  autostart: boolean
  open: boolean
  /** Print the effective settings and workspaces and exit without starting anything. */
  printConfig: boolean
}

/**
 * Exits when a workspace's files are not a config this release can run. A pending migration is
 * reported first, since it also sets `configError` and only needs `migrate`.
 */
function refuseUnusableWorkspace(id: string, store: WorkspaceStore): void {
  if (store.pendingMigrations.length > 0) {
    logger.error(`refusing to start: workspace "${id}" needs ${store.pendingMigrations.length} migration(s) before ${appVersion()} can use it`)
    logger.info(`run \`${invocation()} migrate\` to see and apply them`)
    process.exit(1)
  }
  if (store.configError !== null) {
    logger.error(`refusing to start: workspace "${id}": ${store.configError}`)
    // Name only the file that is actually broken.
    const broken = store.brokenConfigFiles
    logger.info(`fix ${broken.join(' and ')}, or install the release that wrote ${broken.length === 1 ? 'it' : 'them'}`)
    process.exit(1)
  }
}

/**
 * Runs the control plane in this process until it is stopped. `up` detaches a child that calls this;
 * `--foreground` (systemd, docker) calls it directly.
 */
export async function runControlPlane(options: ControlPlaneOptions): Promise<void> {
  // Caught rather than thrown: in a detached child an unhandled rejection is a stack trace, not one line.
  try {
    ensureLayout()
  }
  catch (error) {
    logger.error(errorMessage(error))
    process.exit(1)
  }
  restrictStateDir()

  const existing = readRuntime()
  // A live pid is not proof the panel is up (pids are recycled). `--print-config` starts nothing,
  // so it skips this guard.
  if (!options.printConfig && existing !== null && existing.pid !== process.pid && await runtimeIsAlive(existing)) {
    logger.error(`already running (pid ${existing.pid}) at ${existing.url} — run \`${invocation()} down\` first`)
    process.exit(1)
  }
  // Deleted only when nothing is behind the pid; see `runtimeIsGone`.
  if (existing !== null && await runtimeIsGone(existing))
    clearRuntime(existing)

  const settings = new GlobalSettingsStore()
  // `--print-config` only looks: a fresh home stays as it was.
  settings.load({ write: !options.printConfig })
  if (!options.printConfig)
    settings.writeJsonSchema()

  // A settings file this release cannot read is refused rather than run with defaults. A pending
  // migration also sets `configError`, so its advice (`migrate`) comes first.
  if (settings.pendingMigrations.length > 0) {
    logger.error(`refusing to start: ${settings.path} needs ${settings.pendingMigrations.length} migration(s) before ${appVersion()} can use it`)
    logger.info(`run \`${invocation()} migrate\` to see and apply them`)
    process.exit(1)
  }
  if (settings.configError !== null) {
    logger.error(`refusing to start: ${settings.configError}`)
    logger.info(`fix ${settings.path}, or install the release that wrote it`)
    process.exit(1)
  }

  const registry = new WorkspaceRegistry()
  registry.load({ write: !options.printConfig })
  if (registry.configError !== null) {
    logger.error(`refusing to start: ${registry.configError}`)
    process.exit(1)
  }

  const secrets = new SecretsStore(globalSecretsPath, undefined, 'global')
  // An unparsable secrets file is refused, never treated as a first boot that would overwrite it.
  if (secrets.configError !== null) {
    logger.error(`refusing to start: ${secrets.configError}`)
    logger.info('fix or restore the file, or move it aside to start fresh — starting fresh discards it')
    process.exit(1)
  }
  // Every workspace's files are checked, without writing, before a first boot arms a password or
  // `--port` is saved.
  for (const workspace of options.printConfig ? [] : registry.all()) {
    const store = new WorkspaceStore(workspace.id, workspaceSettingsPath(workspace.id), workspaceServersPath(workspace.id))
    store.load({ write: false })
    refuseUnusableWorkspace(workspace.id, store)
  }

  const auth = new AuthService(secrets, () => settings.control.auth)
  const tls = new TlsStore(tlsDir)
  const hub = new EventHub()

  let app: AppType | undefined
  const token = newToken()
  /** The record `run.json` holds, once the listener is up; rewritten when it moves. */
  let runtime: Runtime | undefined

  const configured = settings.control
  const intendedHost = options.host === undefined ? configured.host : parseBind(options.host)
  if (intendedHost === null) {
    logger.error(`invalid control host: ${String(options.host)} (expected local, lan or an ipv4 address)`)
    process.exit(1)
  }

  // `--port`/`--host` move the listener; the persisted value only follows the port preflight.
  const intended = { host: intendedHost, port: options.port ?? configured.port }
  if (!Number.isInteger(intended.port) || intended.port <= 0 || intended.port > 65535) {
    logger.error(`invalid control port: ${String(options.port)}`)
    process.exit(1)
  }

  const controlServer = new ControlServer(
    {
      fetch: (request) => {
        if (!app)
          throw new Error('the control app is not ready yet')
        return app.fetch(request)
      },
      trustProxy: () => settings.control.auth.trustProxy,
      // `servable()`, not `load()`: srvx throws synchronously on a mismatched pair. It falls back to http.
      tls: () => (settings.control.tls.enabled ? tls.servable() : null),
      // A live move re-listens without a restart, and `run.json` follows it.
      onListen: (endpoint) => {
        if (runtime === undefined)
          return
        runtime = { ...runtime, url: endpoint.url, probeUrl: probeUrlFor(endpoint), protocol: endpoint.protocol, port: endpoint.port, bindHost: endpoint.bindHost }
        try {
          writeRuntime(runtimeSchema.assert(runtime), runtime)
        }
        catch (error) {
          logger.warn(`could not update run.json after the listener moved: ${errorMessage(error)}`)
        }
      },
    },
    { host: intended.host, port: intended.port, tls: settings.control.tls.enabled },
  )

  // Return before a boot password is armed: printing must leave no credential behind. A refused
  // listener is only a warning here.
  if (options.printConfig) {
    const planned = checkExposure({ ...configured, host: intended.host }, auth.passwordSet, auth.usingDefaultPassword)
    if (planned.blockedReason !== null)
      logger.warn(`this config would be refused at startup: ${planned.blockedReason}`)
    printEffectiveConfig(settings, registry)
    return
  }

  // A first boot needs an account. Its secret is generated, not a shipped default, and kept in the
  // 0600 secrets file until changed so `status` can show it.
  if (!auth.passwordSet) {
    const initial = generateInitialPassword()
    auth.ensureDefaultAccount(initial)
    logger.warn(`no account existed — created "default" with the first-run secret "${initial}"; sign in as default with it, then change it in Global settings → Accounts (\`status\` shows it until you do)`)
  }

  // Never serve the panel beyond loopback without a password behind it.
  const exposure = checkExposure({ ...configured, host: intended.host }, auth.passwordSet, auth.usingDefaultPassword)
  if (exposure.blockedReason !== null) {
    logger.error(`refusing to start: ${exposure.blockedReason}`)
    // The reason names its own fix; this is the other way out, which always works.
    logger.info(`or keep the panel on this machine: \`${invocation()} up --host local\``)
    process.exit(1)
  }
  // Not a refusal: trusting the header has legitimate uses.
  const trustWarning = proxyTrustWarning({ ...configured, host: intended.host })
  if (trustWarning !== null)
    logger.warn(trustWarning)

  if (!(await isPortFree(intended.port))) {
    const holders = await listPortHolders(intended.port)
    logger.error(`control port ${intended.port} is already in use${holders.length > 0 ? ` by pid ${holders.join(', ')}` : ''} — another home-hosted, or something else on this port`)
    process.exit(1)
  }

  if (intended.host !== configured.host || intended.port !== configured.port)
    settings.updateControl({ host: intended.host, port: intended.port })

  const ui = new UiService({ dataRoot: hhDir, stockDir: path.join(packageRoot(), 'uis', 'stock', 'dist') })
  // An install killed between its two renames leaves `.ui` missing; put it back before anything reads it.
  const uiRecovery = ui.recover()
  if (uiRecovery.restored !== null)
    logger.warn(`ui:      restored the installed UI from ${uiRecovery.restored} — an earlier update was interrupted`)

  let panel: PanelService | undefined
  const hostMonitor = new HostMonitor(
    () => settings.host,
    target => resolveUserPath(resolveTemplate(target, { projectDir, dataRoot, home: os.homedir() })),
    {
      notify: (event: NotificationEvent) => {
        for (const workspace of panel?.workspaces() ?? []) workspace.notifications.notify(event)
      },
    },
  )

  // Created before the panel so the state frame can carry it; resolves entries lazily.
  const proxy = new ProxyService({
    settings,
    binDir: proxyBinDir,
    engineDir: proxyEngineDir,
    configPath: proxyConfigPath,
    previousConfigPath: proxyPreviousConfigPath,
    stateDir: proxyStateDir,
    adminPath: proxyAdminPath,
    logDir: path.join(hhDir, '.logs'),
    tlsDir: proxyTlsDir,
    control: () => controlServer.endpoint,
    resolveServer: (workspaceId, serverId) => {
      const found = panel?.findServer(workspaceId, serverId)
      if (found === undefined || found === null)
        return null
      const view = panel?.serverViews(workspaceId).find(entry => entry.id === serverId)
      const port = view?.config.port ?? null
      if (port === null)
        return { url: null, message: `"${serverId}" has no port to forward to` }
      const isOnDemand = view !== undefined && waitsForVisit(view.config)
      // Not before it answers: its visitors wait on a page that says so.
      if (isOnDemand && view.status !== 'running')
        return { url: null, message: view.status === 'starting' ? `"${workspaceId}/${serverId}" is starting` : `"${workspaceId}/${serverId}" is asleep: the next visit starts it`, onDemand: { asleep: true } }
      if (view?.status !== 'running' && view?.status !== 'starting')
        return { url: null, message: `"${workspaceId}/${serverId}" is ${view?.status ?? 'not running'}` }
      return { url: `${dialHost(view.bindHost)}:${port}`, message: null, ...(isOnDemand ? { onDemand: { asleep: false } } : {}) }
    },
    // DNS-01 writes through the workspace account the route names; credentials stay in that workspace.
    resolveDnsAccount: (workspaceId, accountId) => {
      const found = panel?.findDnsAccount(workspaceId, accountId)
      if (found === undefined || found === null)
        return null
      return { provider: found.account.provider, credentials: found.credentials }
    },
    listDnsAccounts: () => panel?.listDnsAccounts() ?? [],
    defaultWorkspaceId: () => registry.defaultId,
    exposureBlocked: documentHosts => checkProxyExposure(settings.proxy, settings.control.auth.enabled, auth.passwordSet, auth.usingDefaultPassword, [controlServer.endpoint.port, settings.control.port], documentHosts),
    onStateChange: () => panel?.notifyStateChange(),
  })

  // Panel-wide, like the host's: every workspace's destinations get it.
  const announce = (event: NotificationEvent): Promise<AnnounceOutcome> => announceAll((panel?.workspaces() ?? []).map(workspace => workspace.notifications), event)
  const backupAlerts = new BackupAlerts({ file: path.join(alertsDir, 'backup.json'), announce })
  const certificateAlerts = new CertificateAlerts({
    file: path.join(alertsDir, 'certificates.json'),
    announce,
    served: () => {
      const served = proxy.servedCertificates()
      if (settings.control.tls.enabled)
        served.set('this panel', panelCertificate(tls.status(true)))
      return served
    },
  })

  const audit = new AuditLog({ file: auditLogPath, onError: error => logger.warn(`audit:    a change could not be recorded: ${errorMessage(error)}`) })
  const accessAlerts = new AccessAlerts({
    file: path.join(alertsDir, 'access.json'),
    announce,
    current: () => {
      const { accounts } = secrets
      // Read first: the read is what finds the error.
      return secrets.configError !== null || settings.configError !== null ? null : { accounts, control: settings.control, proxy: settings.proxy }
    },
    recentChanges: () => audit.recent(100),
  })
  auth.onNotice = line => accessAlerts.note(line)
  auth.onUsed = (accountId, ip) => accessAlerts.used(accountId, ip)

  // The panel and backups need each other; one closure bridges the pair.
  const backups = new BackupService({
    dataRoot: hhDir,
    getConfig: () => settings.backups,
    scheduleReporter: backupAlerts,
    getSources: () => panel!.backupSources(),
    getSchedulePassword: () => secrets.backupPassword,
    ensureWorkspace: input => panel?.ensureWorkspace(input),
    onRestored: () => panel?.reloadAll(),
    onLoadPending: (workspaceId, serverId, dumpDir) => panel?.stagePendingLoad(workspaceId, serverId, dumpDir),
  })

  const visits = new Visits({ workspaces: () => panel?.workspaces() ?? [], routes: () => proxy.servedRoutes(), inProgress: () => proxy.inProgress(), applyRoutes: () => void proxy.apply().catch((error: unknown) => logger.warn(`proxy:    could not apply the routes for a visitor: ${errorMessage(error)}`)), dir: proxy.visitsDir })

  panel = new PanelService({
    registry,
    settings,
    secrets,
    auth,
    tls,
    backups,
    ui,
    hostMonitor,
    alerts: [backupAlerts, certificateAlerts, accessAlerts],
    visits,
    hub,
    updates: new UpdateCheckService({ enabled: () => settings.control.updateCheck, file: updateCheckPath, running: appVersion() }),
    control: () => controlServer.endpoint,
    proxy: () => proxy,
    autostart: options.autostart,
  })

  // A bad workspace file refuses the start, before the listener binds or `run.json` exists.
  for (const workspace of panel.workspaces()) {
    // Checked again on the files the runtime actually loaded.
    refuseUnusableWorkspace(workspace.id, workspace.store)
    // A bad workspace secrets file must not be replaced by a fresh one.
    if (workspace.secrets.configError !== null) {
      logger.error(`refusing to start: workspace "${workspace.id}": ${workspace.secrets.configError}`)
      logger.info('fix or restore the file, or move it aside to start fresh — starting fresh discards it')
      process.exit(1)
    }
  }

  let shuttingDown = false
  const shutdown = async (reason: string, options: { withPersistent?: boolean } = {}): Promise<void> => {
    if (shuttingDown)
      return
    shuttingDown = true
    logger.info(`${reason} — stopping ${panel!.serverViews().length} server(s) across ${panel!.workspaces().length} workspace(s)`)
    if (proxy.status().state === 'running')
      logger.info('reverse proxy: left running (stop it from the panel, or switch the proxy off first)')
    if (runtime !== undefined)
      clearRuntime(runtime)
    // A listen during teardown must not write the record back.
    runtime = undefined
    auth.dispose()
    proxy.dispose()
    await panel!.dispose(options)
    await controlServer.close(true)
    process.exit(0)
  }

  app = createRootApp({
    panel,
    hub,
    auth,
    secrets,
    controlServer,
    tls,
    backups,
    ui,
    proxy,
    // Read per request, so DNS-01 can be switched on without a restart.
    challenge: new AcmeChallengeService({
      auth: () => (proxy.config.dns01.enabled ? proxy.challengeAuth() : null),
      accountFor: fqdn => proxy.challengeAccount(fqdn),
      onResult: (result) => {
        if (!result.ok)
          logger.warn(`proxy:    the DNS-01 challenge for ${result.fqdn} failed (${result.action}): ${result.message}`)
      },
    }),
    runtimeToken: token,
    // Every MCP tool call, so "what did that agent do" is answerable from the panel.
    mcpCalls: new McpCallLog({ file: mcpCallLogPath, onError: error => logger.warn(`mcp:      a tool call could not be recorded: ${errorMessage(error)}`) }),
    audit,
    onShutdown: options => shutdown('shutdown requested locally', options),
  })

  await controlServer.start()
  // Warmed so the first state frame shows which backups are password-protected.
  await backups.warm()
  // What a killed run unpacked, which nothing else removes until the next backup.
  await sweepStaging(backups.directory)
  // Reattach to an engine that outlived the panel, or start the one this config asks for.
  await proxy.initialize()

  const endpoint = controlServer.endpoint
  runtime = {
    version: appVersion(),
    pid: process.pid,
    url: endpoint.url,
    probeUrl: probeUrlFor(endpoint),
    protocol: endpoint.protocol,
    port: endpoint.port,
    bindHost: endpoint.bindHost,
    startedAt: Date.now(),
    projectDir,
    dataRoot,
    configPath: hhDir,
    logFile: daemonLogPath,
    token,
  }
  writeRuntime(runtimeSchema.assert(runtime), existing)
  try {
    registerPanel(runtime, options.entry)
  }
  catch {
    logger.warn('Could not register this panel for local discovery')
  }
  const parentHome = process.env.HHOSTED_PANEL_HOME
  if (parentHome !== undefined && parentHome.length > 0 && parentHome !== dataRoot) {
    try {
      writeFileAtomic(parentPanelPath, `${JSON.stringify({ home: parentHome })}\n`, { mode: 0o600 })
    }
    catch (error) {
      logger.warn(`could not record the panel that started this one: ${errorMessage(error)}`)
    }
  }

  logger.box(`home-hosted ${runtime.version}\n${endpoint.url}`)
  logger.info(`state:   ${hhDir}`)
  logger.info(`settings: ${settings.path}${auth.passwordSet ? '' : ' (no password set)'}`)
  const accountState = (): string => {
    if (!auth.isRequired())
      return 'disabled'
    const count = auth.listAccounts().filter(account => account.enabled).length
    return `required (${count} account${count === 1 ? '' : 's'}${auth.usingDefaultPassword ? ', first-run secret' : ''})`
  }
  logger.info(`auth:    ${accountState()}${exposure.exposed ? ' · exposed beyond loopback' : ''}`)
  logger.info(`project: ${projectDir}`)
  for (const workspace of panel.workspaces()) {
    logger.info(`workspace ${workspace.id} "${workspace.label}" — ${workspace.store.servers.length} server(s) · ${workspace.logsDir}`)
    if (workspace.store.configError !== null)
      logger.error(`workspace ${workspace.id}: ${workspace.store.configError}`)
    for (const warning of workspace.store.configWarnings) logger.warn(`workspace ${workspace.id}: ${warning}`)
  }
  for (const warning of [...settings.configWarnings, ...registry.configWarnings]) logger.warn(warning)
  if (ui.custom) {
    const meta = ui.status().meta
    logger.warn(`custom UI in use${meta === null ? '' : ` (${meta.name}${meta.version === null ? '' : ` ${meta.version}`})`} — if it breaks, run \`${invocation()} ui-revert\``)
    autoUpdateOfficialUi(ui, runtime.version)
  }
  for (const workspace of panel.workspaces()) {
    for (const entry of workspace.supervisor.views())
      logger.info(`  ${`${workspace.id}/${entry.id}`.padEnd(24)} ${entry.config.command} ${entry.config.args.join(' ')}`.trimEnd())
  }

  if (configured.openBrowser || options.open)
    openBrowser(endpoint.url)

  // Report what previous runs' records say even under `--no-autostart`. Awaited before `startAll()`,
  // which would otherwise sweep the same records concurrently.
  for (const workspace of panel.workspaces()) {
    try {
      await workspace.supervisor.reportAwayChildren()
    }
    catch (error) {
      logger.error('reporting a child that died with the previous panel failed', error)
    }
  }

  if (options.autostart) {
    void panel.startAll().catch((error: unknown) => {
      logger.error('autostart failed', error)
    })
  }

  // A failure while tearing down must still end the process.
  const onSignal = (signal: string): void => {
    void shutdown(signal).catch((error: unknown) => {
      logger.error(`shutdown after ${signal} failed`, error)
      process.exit(1)
    })
  }
  process.on('SIGINT', () => onSignal('SIGINT'))
  process.on('SIGTERM', () => onSignal('SIGTERM'))
}

/** `--print-config`: the global settings and every workspace, without starting anything. */
function printEffectiveConfig(settings: GlobalSettingsStore, registry: WorkspaceRegistry): void {
  const workspaces = registry.all().map((workspace) => {
    const dir = path.join(hhDir, workspace.id)
    const read = (name: string): unknown => {
      try {
        // `readStateFile`: these files are hand-edited and may carry a Windows BOM.
        return JSON.parse(readStateFile(path.join(dir, name)))
      }
      catch {
        return null
      }
    }
    return { id: workspace.id, label: workspace.label, settings: read('settings.json'), servers: read('servers.config.json') }
  })

  process.stdout.write(`${JSON.stringify({ settings: settings.rawConfig, workspaces }, null, 2)}\n`)
}

/** `.hh` is the owner's alone; tightened on every boot so an older home is fixed too. */
function restrictStateDir(): void {
  if (process.platform === 'win32')
    return
  try {
    ensureStateDir(hhDir)
    fs.chmodSync(hhDir, 0o700)
  }
  catch (error) {
    logger.warn(`could not restrict ${hhDir} to its owner: ${errorMessage(error)}`)
  }
}
