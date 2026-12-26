import type { AppSelf } from '#src/api/mcp'
import type { SecretsStore } from '#src/config/secrets'
import type { AcmeChallengeService } from '#src/services/acme-challenge'
import type { AuditLog } from '#src/services/audit-log'
import type { AuthService } from '#src/services/auth'
import type { BackupService } from '#src/services/backups'
import type { ControlServer } from '#src/services/control-server'
import type { EventHub } from '#src/services/events'
import type { McpCallLog } from '#src/services/mcp-call-log'
import type { PanelService } from '#src/services/panel'
import type { ProxyService } from '#src/services/proxy'
import type { TlsStore } from '#src/services/tls'
import type { UiService } from '#src/services/ui'
import { compress } from 'hono/compress'
import { createAcmeChallengeRoute } from '#src/api/acme'
import { createAuditRoute } from '#src/api/audit'
import { createAuthRoute } from '#src/api/auth/$.routes'
import { createBackupsRoute } from '#src/api/backups'
import { createConfigHistoryRoute } from '#src/api/config-history'
import { createControlRoute } from '#src/api/control'
import { createDdnsRoute } from '#src/api/ddns'
import { createDeployHookRoute } from '#src/api/deploy-hook'
import { createEventsRoute } from '#src/api/events'
import { createGateRoute } from '#src/api/gate'
import { createHealthRoute } from '#src/api/health'
import { createJobsRoute } from '#src/api/jobs'
import { createLocalApiRoute } from '#src/api/local-api'
import { createLogsRoute } from '#src/api/logs'
import { createMcpApiRoute, createMcpLocalRoute } from '#src/api/mcp'
import { createMetricsRoute } from '#src/api/metrics'
import { createNotificationsRoute } from '#src/api/notifications'
import { createProxyRoute } from '#src/api/proxy'
import { createServersRoute } from '#src/api/servers/$.routes'
import { createSettingsRoute } from '#src/api/settings'
import { createStateRoute } from '#src/api/state'
import { createStaticRoute } from '#src/api/static'
import { createTlsRoute } from '#src/api/tls'
import { createWorkspacesRoute } from '#src/api/workspaces/$.routes'
import { createWslTemperatureRoute } from '#src/api/wsl-temperature'
import { asChangeOf } from '#src/config/change-log'
import { errorHandler } from '#src/helpers/error'
import { appFactory } from '#src/helpers/factory'
import { logger } from '#src/helpers/logger'
import { createAudit } from '#src/middleware/audit'
import { createAuthGuard, requestOrigin } from '#src/middleware/auth'
import { createBodyLimitGuard } from '#src/middleware/body-limit'
import { createHostGuard } from '#src/middleware/host'
import { localOrigin } from '#src/middleware/local-control'
import { createTokenScopeGuard } from '#src/middleware/token-scope'
import { setupOpenAPI } from '#src/openapi'

/**
 * What the routes are handed: panel-wide services only. Workspace-owned ones are resolved per request
 * from `panel.requireWorkspace(...)`.
 */
export interface AppDeps {
  panel: PanelService
  hub: EventHub
  auth: AuthService
  secrets: SecretsStore
  controlServer: ControlServer
  tls: TlsStore
  backups: BackupService
  ui: UiService
  /** The panel-wide reverse proxy: engine, routes and its own TLS pair. */
  proxy: ProxyService
  /** Answers the engine's DNS-01 challenges through a route's DNS account. */
  challenge: AcmeChallengeService
  /** Token for the local `down` command, and the graceful stop it asks for. */
  runtimeToken: string
  /** Where every dispatched MCP tool call is recorded; absent keeps no log (a test may want that). */
  mcpCalls?: McpCallLog
  /** Where every change asked for is recorded; absent keeps no log. */
  audit?: AuditLog
  /** `withPersistent` is `down --with-persistent`: end the persistent entries too. */
  onShutdown: (options?: { withPersistent?: boolean }) => Promise<void>
}

/**
 * The root app: middleware and sub-routes only. One chained expression on purpose — that keeps the
 * route map in the type `AppType` hands to `hc<AppType>` and `setupOpenAPI`.
 */
export function createRootApp(deps: AppDeps) {
  // The MCP routes call `/api` in-process; the app they call is the one built below.
  const self: AppSelf = {}
  const app = appFactory.createApp()
    .use('*', async (c, next) => {
      const started = Date.now()
      await next()
      logger.debug(`${c.req.method} ${new URL(c.req.url).pathname} ${c.res.status} ${Date.now() - started}ms`)
    })

    // Hono's `compress()` excludes `text/event-stream`, which is load-bearing: compressing the SSE
    // stream would buffer frames and freeze the live UI.
    .use('*', compress())

    .onError(errorHandler)

    // Before anything else: a rebound public name must not reach a single route.
    .use('*', createHostGuard(() => [...deps.panel.settings.control.allowedHosts, ...deps.proxy.panelHosts()]))

    // Around the guards, so what they refuse is recorded as well.
    .use('/_hh/*', createAudit(deps))
    .use('/api/*', createAudit(deps))

    // What a request saves is recorded in the config history as its caller's.
    .use('/_hh/*', (c, next) => c.req.method === 'GET' ? next() : asChangeOf(localOrigin(c), next))
    // Outside `/api`: no session, but the `run.json` token and a loopback peer.
    .route('/_hh', createControlRoute(deps))
    .route('/_hh', createMcpLocalRoute(deps, self))
    .route('/_hh', createLocalApiRoute(deps, self))

    // The engine's DNS-01 channel: loopback-only, behind credentials the panel generates.
    .route('/_acme', createAcmeChallengeRoute(deps))

    // Who a visitor of a guarded app is: answered to the engine alone.
    .route('/_gate', createGateRoute(deps))

    // A Git host's push webhook: no account, but a signature with that server's own secret.
    .route('/_hook', createDeployHookRoute(deps))

    .use('/api/*', createAuthGuard({ auth: deps.auth }))
    // After the auth guard, so the identity is resolved.
    .use('/api/*', createTokenScopeGuard({ defaultWorkspaceId: () => deps.panel.defaultId() }))
    .use('/api/*', (c, next) => c.req.method === 'GET' ? next() : asChangeOf(requestOrigin(c, deps.auth), next))
    // After the guards, so an anonymous caller is refused on identity, not size.
    .use('/api/*', createBodyLimitGuard())

    .route('/api', createAuthRoute(deps))
    .route('/api', createStateRoute(deps))
    .route('/api', createEventsRoute(deps))
    .route('/api', createSettingsRoute(deps))
    .route('/api', createConfigHistoryRoute(deps, self))
    .route('/api', createTlsRoute(deps))
    .route('/api', createWslTemperatureRoute(deps))
    .route('/api', createLogsRoute(deps))
    .route('/api', createNotificationsRoute(deps))
    .route('/api', createDdnsRoute(deps))
    .route('/api', createProxyRoute(deps))
    .route('/api', createMetricsRoute(deps))
    .route('/api', createAuditRoute(deps))
    .route('/api', createBackupsRoute(deps))
    .route('/api/workspaces', createWorkspacesRoute(deps))
    .route('/api/servers', createServersRoute(deps))
    // Jobs are their own domain: their own file, their own routes.
    .route('/api', createJobsRoute(deps))
    .route('/api', createMcpApiRoute(self, deps))

    .route('/', createHealthRoute(deps))

  // Generated from the finished route table, and routed before the static catch-all.
  const documented = app.route('/', setupOpenAPI(app))
  const finished = documented.route('/', createStaticRoute({ dir: () => deps.ui.resolveDir() }))
  self.request = (path, init, env) => finished.request(path, init, env)
  return finished
}

/** What a typed client (`hc<AppType>`) and the OpenAPI document are built from. */
export type AppType = ReturnType<typeof createRootApp>
