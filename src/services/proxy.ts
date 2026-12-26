import type { GlobalSettingsStore } from '#src/config/settings'
import type { ProxyAdminTransport, ProxyEngine } from '#src/providers/proxy'
import type { ChallengeAccount } from '#src/services/acme-challenge'
import type { GateSecrets } from '#src/services/app-gate'
import type { ControlEndpoint } from '#src/services/control-server'
import type { ServedCertificate } from '#src/services/proxy-certificates/certificates'
import type { ProxyConfigInput, ProxyUpstreamRoute } from '#src/services/proxy-config'
import type { ChallengeAuth } from '#src/services/proxy-dns01'
import type { GateEndpoint } from '#src/services/proxy-gate'
import type { ResolvedRoute } from '#src/services/proxy-routes'
import type {
  ProxyCertificateState,
  ProxyCertificateView,
  ProxyConfig,
  ProxyDnsAccountView,
  ProxyEngineStatus,
  ProxyPatch,
  ProxyRoute,
  ProxyRouteView,
  ProxyStatus,
  ProxyView,
} from '#src/shared/contracts'
import type { DnsAccountCheck } from '#src/shared/proxy-validate'
import fs from 'node:fs'
import path from 'node:path'
import { DetailedError } from '@namesmt/utils'
import { writeFileAtomic } from '#src/helpers/atomic'
import { dialHost } from '#src/helpers/bind'
import { logger } from '#src/helpers/logger'
import { ensureStateDir, proxyChallengeAuthPath, proxyGateSecretsPath } from '#src/helpers/paths'
import {
  nannySpecPath,
  sweepNannySpecs,
} from '#src/providers/nanny'
import { proxyEngine, proxyEngineInfos } from '#src/providers/proxy'
import { adminRequest, engineMessage } from '#src/providers/proxy/admin'
import { gateSecrets } from '#src/services/app-gate'
import { dialsPanel, primeUpstreamResolutions, primeUpstreams } from '#src/services/exposure'
import { chooseAdmin, readAdmin, unixAdmin } from '#src/services/proxy-admin'
import { CertificateDesk } from '#src/services/proxy-certificates/certificates'
import { forgetStoredCertificates, sweepUnroutedCertificates } from '#src/services/proxy-certificates/stored'
import { adminBlock, boundPorts, renderCaddyConfig } from '#src/services/proxy-config'
import { challengeAuth, DnsAccounts, groupDns01Policies } from '#src/services/proxy-dns01'
import { EngineBinary } from '#src/services/proxy-engine-binary'
import { EngineProcess, PROXY_ID, READY_TIMEOUT_MS } from '#src/services/proxy-engine-process'
import { guardHandlers } from '#src/services/proxy-gate'
import { appliedRecordPath, assertPortsFree, recordApplied } from '#src/services/proxy-ports'
import { documentUpstreams, engineRoutes, panelServingRouteIds, resolveRoutes } from '#src/services/proxy-routes'
import { EngineFactsCache, engineStatus, proxyStatus } from '#src/services/proxy-status'
import { visitsFile } from '#src/services/visits'
import { errorMessage } from '#src/shared/error-message'
import { isPublicHost, routeHostKey } from '#src/shared/proxy-form'

/** A failing `sync()` re-apply backs off from this, doubling to the cap, then stops retrying. */
const SYNC_RETRY_BASE_MS = 2_000
const SYNC_RETRY_MAX_MS = 5 * 60_000
const SYNC_MAX_FAILURES = 8
/** In the sync signature while the engine serves, or may serve, a panel nothing guards. */
const SERVES_UNGUARDED_PANEL = 'serves-unguarded-panel'

export interface ProxyServiceOptions {
  settings: GlobalSettingsStore
  binDir: string
  /** Where the engine may write; also holds the generated configuration. */
  engineDir: string
  configPath: string
  previousConfigPath: string
  stateDir: string
  adminPath: string
  /** How long `version`/`list-modules` may take; overridden in tests. */
  engineCommandTimeoutMs?: number
  /** Where the engine's DNS-01 credentials live, 0600. */
  challengeAuthPath?: string
  /** Where the secrets of the sign-in in front of apps live, 0600. */
  gateSecretsPath?: string
  /** JSONL directory the nanny writes into; the panel's own `.hh/.logs`. */
  logDir: string
  /** Where the uploaded PEM pairs live, one `<id>.crt.pem`/`<id>.key.pem` per entry. */
  tlsDir: string
  /** The live control listener, read lazily — it is created after this service. */
  control: () => ControlEndpoint
  /** `null`: the pair is unknown; a null `url`: it exists but is not up. */
  resolveServer: (workspaceId: string, serverId: string) => { url: string | null, message: string | null, onDemand?: { asleep: boolean } } | null
  /** Test seams: the lifecycle steps that wait on a real engine. */
  waitReady?: () => Promise<boolean>
  chooseAdmin?: () => Promise<ProxyAdminTransport>
  /** How long a stop waits for SIGTERM before escalating; shortened in tests. */
  stopGraceMs?: number
  /** `null` means no account claims the name, so the challenge is refused rather than guessed at. */
  resolveDnsAccount?: (workspaceId: string, accountId: string) => { provider: string, credentials: Record<string, string> | null } | null
  listDnsAccounts?: () => ProxyDnsAccountView[]
  defaultWorkspaceId?: () => string
  /**
   * Injected so the exposure rule keeps its one home in `exposure.ts`. Judges the route table, plus any
   * names an engine configuration serves the panel at.
   */
  exposureBlocked: (documentHosts?: readonly string[]) => string | null
  onStateChange: () => void
}

/**
 * The panel-wide reverse proxy, run under a nanny so a panel restart never drops the public socket.
 * Configuration goes through the atomic `POST /load`, so one that fails leaves the running one.
 */
const configText = (rendered: Record<string, unknown>): string => `${JSON.stringify(rendered, null, 2)}\n`

export class ProxyService {
  private admin: ProxyAdminTransport | null = null
  private lastError: string | null = null

  /** What the last apply was built from — certificates and upstreams — so a change re-applies once. */
  private certificateSignature: string | null = null

  /**
   * The engine may run something else than `configPath` holds, so matching that file proves nothing. True
   * until this process has seen a post accepted: the last panel may have left one unsettled.
   */
  private engineDiffers = true
  /** Names a configuration posted since `configPath` was written may serve the panel at. */
  private readonly postedPanelHosts = new Set<string>()

  private gate: GateSecrets | null = null
  private readonly certificates: CertificateDesk
  private readonly accounts: DnsAccounts
  private readonly binary: EngineBinary
  private readonly process: EngineProcess
  private readonly facts: EngineFactsCache

  constructor(private readonly options: ProxyServiceOptions) {
    this.certificates = new CertificateDesk({
      tlsDir: options.tlsDir,
      logDir: options.logDir,
      engineDir: options.engineDir,
      settings: options.settings,
      config: () => this.config,
      onChanged: () => {
        // A pair can cover a route that had no certificate: the next apply is rebuilt.
        this.certificateSignature = null
        this.options.onStateChange()
      },
    })
    this.accounts = new DnsAccounts({
      config: () => this.config,
      resolveDnsAccount: options.resolveDnsAccount,
      listDnsAccounts: options.listDnsAccounts,
      defaultWorkspaceId: options.defaultWorkspaceId,
    })
    this.binary = new EngineBinary({
      binDir: options.binDir,
      engine: () => this.engine,
      commandTimeoutMs: options.engineCommandTimeoutMs,
    })
    this.process = new EngineProcess(options)
    this.facts = new EngineFactsCache({
      stateDir: options.stateDir,
      binary: this.binary,
      installed: () => this.installed(),
      adminSocket: () => (this.admin?.kind === 'unix' ? this.admin.path : null),
    })
  }

  get config(): ProxyConfig {
    return this.options.settings.proxy
  }

  saveCertificate(id: string, label: string, certificate: string, privateKey: string): { ok: boolean, error?: string } {
    return this.certificates.saveCertificate(id, label, certificate, privateKey)
  }

  /** Removes a pair — refused while a route still serves it. */
  clearCertificate(id: string): void {
    this.certificates.clearCertificate(id)
  }

  certificateViews(): ProxyCertificateView[] {
    return this.certificates.certificateViews()
  }

  /** Kept on this class rather than called on the desk: it is the seam the sync tests stub. */
  certificateFor(route: ProxyRoute): { state: ProxyCertificateState, message: string | null, retryInMinutes?: number } {
    return this.certificates.certificateFor(route)
  }

  /** What the expiry alert watches; empty while the proxy is off. */
  servedCertificates(): Map<string, ServedCertificate | null> {
    return this.config.enabled ? this.certificates.servedCertificates() : new Map()
  }

  get engine(): ProxyEngine {
    const engine = proxyEngine(this.config.engine)
    if (engine === null)
      throw new DetailedError(`unknown proxy engine "${this.config.engine}"`, { statusCode: 500, code: 'UNKNOWN_ENGINE' })
    return engine
  }

  get enginePath(): string {
    return this.binary.path
  }

  panelHosts(): string[] {
    return this.config.routes.filter(route => route.enabled && route.target === 'panel').map(route => route.host)
  }

  challengeAuth(): ChallengeAuth {
    return challengeAuth(this.options.challengeAuthPath ?? proxyChallengeAuthPath)
  }

  gateSecrets(): GateSecrets {
    return this.gate ??= gateSecrets(this.options.gateSecretsPath ?? proxyGateSecretsPath)
  }

  /** The settings of the last accepted configuration; `null` until this process applied one. */
  private appliedSettings: string | null = null

  get visitsDir(): string {
    return path.join(this.options.stateDir, 'visits')
  }

  /** The routes, while the engine runs exactly the configuration they make: only then does it count their visits. */
  servedRoutes(): readonly ProxyRoute[] {
    if (!this.config.enabled || this.engineDiffers || this.status().state !== 'running' || !fs.existsSync(this.options.configPath))
      return []
    const { routes: withheld } = this.withheld()
    if (fs.readFileSync(this.options.configPath, 'utf8') !== configText(this.render(withheld)))
      return []
    const served = new Set(this.engineRoutes(withheld).map(({ id }) => id))
    return this.config.routes.filter(({ id }) => served.has(id))
  }

  /** Requests in progress by upstream address; `null` when the engine does not answer. */
  async inProgress(): Promise<Map<string, number> | null> {
    try {
      const { status, body } = await this.request('GET', '/reverse_proxy/upstreams')
      const upstreams: unknown = status === 200 ? JSON.parse(body) : null
      return Array.isArray(upstreams) ? new Map(upstreams.map(({ address, num_requests: count }) => [String(address), Number(count)])) : null
    }
    catch {
      return null
    }
  }

  /** Where the engine asks who a visitor is, once a route needs it. */
  private gateInput(routes: readonly Pick<ProxyUpstreamRoute, 'access' | 'onDemand'>[]): GateEndpoint | undefined {
    if (!routes.some(route => route.access?.signIn === true || route.onDemand?.asleep === true))
      return undefined
    const { bindHost, port, protocol } = this.options.control()
    return { dial: `${dialHost(bindHost)}:${port}`, tls: protocol === 'https', secret: this.gateSecrets().engine }
  }

  /** The DNS-01 renderer input: one policy per account, since an engine policy carries one provider. */
  private dns01Input(routes: readonly ProxyUpstreamRoute[]): ProxyConfigInput['dns01'] {
    if (!this.config.dns01.enabled)
      return undefined
    const endpoint = this.options.control()
    const auth = this.challengeAuth()

    const policies = groupDns01Policies(routes, host => this.accounts.resolveAccount(host))

    return {
      resolvers: this.config.dns01.resolvers,
      // The bound address: for a specific bind, `127.0.0.1` refuses.
      endpoint: `${endpoint.protocol}://${dialHost(endpoint.bindHost)}:${endpoint.port}/_acme`,
      username: auth.username,
      password: auth.password,
      policies,
    }
  }

  /** The account that answers a challenge for this name, or `null` when none may. */
  challengeAccount(fqdn: string): ChallengeAccount | null {
    return this.accounts.challengeAccount(fqdn)
  }

  /** What a route's `dnsAccount` refers to, for the save-time check. */
  checkDnsAccount(reference: string, workspaceId = ''): DnsAccountCheck | null {
    return this.accounts.checkDnsAccount(reference, workspaceId)
  }

  // ------------------------------------------------------------------ lifecycle

  /**
   * Called once at boot. A running engine is reattached, not restarted: unlike a
   * server entry it was never the panel's child, so it is still serving.
   */
  async initialize(): Promise<void> {
    ensureStateDir(this.options.stateDir, 0o700)
    // A spec on disk belongs to a nanny that never read it.
    const swept = sweepNannySpecs(this.options.stateDir)
    if (swept > 0)
      logger.warn(`proxy:    removed ${swept} unread nanny spec file(s)`)
    this.admin = readAdmin(this.options.adminPath)

    if (!this.config.enabled) {
      // Switched off by a hand edit or a restore while the panel was down: the engine would keep
      // serving the old routes while the page reads "off".
      await this.stopIfDisabled().catch((error: unknown) => {
        logger.warn(`proxy:    could not stop the engine of a proxy that is switched off: ${errorMessage(error)}`)
      })
      return
    }
    // Resolve first: the exposure verdict judges hostnames by where they resolve.
    await primeUpstreamResolutions(this.config)
    const { blocked } = this.withheld()
    if (blocked !== null) {
      // A hand-edited config can ask for what a settings write would have refused.
      this.lastError = blocked
      logger.error(`proxy:    not starting — ${blocked}`)
      return
    }
    if (!this.installed()) {
      this.lastError = 'the proxy engine is not installed'
      return
    }

    const live = await this.process.live().catch((error: unknown) => {
      this.lastError = errorMessage(error)
      logger.error(`proxy:    ${this.lastError}`)
      return null
    })
    if (live === null)
      return
    if (live) {
      logger.info(`proxy:    reattached to the running ${this.config.engine} engine`)
      // A reattached engine still holds the config from before this panel started (after an upgrade, the
      // old shape); applying is a no-op when nothing changed.
      await this.apply().catch((error: unknown) => {
        logger.warn(`proxy:    could not apply the current configuration to the reattached engine: ${errorMessage(error)}`)
      })
      return
    }
    try {
      await this.start()
    }
    catch (error) {
      this.lastError = errorMessage(error)
      logger.error(`proxy:    could not start: ${this.lastError}`)
    }
  }

  /** `status()` reads a disabled proxy as off whatever runs, so this asks the nanny state. True when it stopped one. */
  async stopIfDisabled(): Promise<boolean> {
    return this.exclusive(async () => {
      // Asked in the queue: a start or stop ahead of this one may have settled it.
      if (this.config.enabled || !this.process.isRunning())
        return false
      logger.info('proxy:    the reverse proxy is switched off — stopping its running engine')
      await this.stopNow()
      return true
    })
  }

  status(): ProxyStatus {
    if (!this.config.enabled)
      return { state: 'off', pid: null, urls: [], certExpiryDays: null, since: null, lastError: null }
    return proxyStatus(this.config, {
      facts: adminPath => this.facts.read(adminPath),
      certExpiryDays: () => this.certificates.certSnapshot().days,
      verifiedAt: key => this.process.verifiedAt(key),
      admin: this.admin,
      lastError: this.lastError,
    })
  }

  // --------------------------------------------------------------------- config

  /** Backoff for a failing `sync()` re-apply; see the retry notes there. */
  private nextSyncAttemptAt = 0
  private syncFailures = 0
  private lastSyncError: string | null = null
  /** The signature whose applies failed too often to keep trying. */
  private abandoned: string | null = null
  /** Whether the last pass found an unguarded panel, so a new one does not wait out an older backoff. */
  private sawUnguarded = false
  /** The sync pass in flight; a second caller joins it rather than counting its failure twice. */
  private syncing: Promise<void> | null = null
  /** The tail of the engine work queue (see `exclusive`). */
  private engineQueue: Promise<void> = Promise.resolve()

  recordError(message: string | null): void {
    this.lastError = message
    this.options.onStateChange()
  }

  update(patch: ProxyPatch): ProxyConfig {
    const config = this.options.settings.updateProxy(patch)
    this.options.onStateChange()
    return config
  }

  /**
   * Makes the engine ask the CA again for one name, without restarting it. Caddy keeps a pair until the
   * name leaves its config, so the name is reloaded out (its stored pair dropped) and back in.
   */
  retryCertificate(routeId: string): Promise<void> {
    return this.exclusive(() => this.retryCertificateNow(routeId))
  }

  private async retryCertificateNow(routeId: string): Promise<void> {
    const route = this.config.routes.find(entry => entry.id === routeId)
    if (route === undefined)
      throw new DetailedError(`unknown route "${routeId}"`, { statusCode: 404, code: 'PROXY_ROUTE_UNKNOWN' })
    if (route.tls !== 'auto' || !isPublicHost(route.host)) {
      throw new DetailedError(`"${route.host}" is not a name a CA issues for, so there is nothing to retry`, { statusCode: 400, code: 'PROXY_CERT_NOT_MANAGED' })
    }
    if (!this.installed())
      throw new DetailedError('the proxy engine is not installed yet', { statusCode: 400, code: 'ENGINE_MISSING' })
    if (this.status().state !== 'running') {
      // Nothing is serving the certificate, so there is nothing to make it let go of.
      forgetStoredCertificates(this.options.engineDir, route.host)
      await this.applyNow({ force: true })
      return
    }

    // Every route on this hostname leaves: the certificate belongs to the name. Refuse when the staged
    // config would serve nothing, since a `load` the engine accepts would take the site dark.
    const hostKey = routeHostKey(route.host)
    await primeUpstreamResolutions(this.config)
    const sameHost = this.config.routes.filter(entry => routeHostKey(entry.host) === hostKey).map(entry => entry.id)
    const staged = this.render(new Set([...sameHost, ...this.withheld().routes]))
    if (boundPorts(staged).length === 0) {
      throw new DetailedError(
        `making the engine forget its certificate for "${route.host}" would leave nothing served — add another working route first`,
        { statusCode: 409, code: 'PROXY_CERT_RETRY_LAST_ROUTE' },
      )
    }
    const servedText = fs.existsSync(this.options.configPath) ? fs.readFileSync(this.options.configPath, 'utf8') : null
    try {
      await this.load(staged)
      forgetStoredCertificates(this.options.engineDir, route.host)
      await this.applyNow({ force: true })
    }
    catch (error) {
      // The engine may still be on the staged config, which leaves this name dark: put back what it
      // served before. Its stored pair is already gone, so the engine still asks the CA again.
      if (servedText !== null && this.engineDiffers) {
        await this.restoreServed(servedText).catch((restoreError: unknown) => {
          logger.error(`proxy:    could not restore the configuration after a failed certificate retry: ${errorMessage(restoreError)}`)
        })
      }
      throw error
    }
  }

  /** Puts back what the engine served, or the current table when that would now publish an unguarded panel. */
  private async restoreServed(text: string): Promise<void> {
    const served: unknown = JSON.parse(text)
    await this.primeDocument(served)
    if (this.documentBlocked(served) !== null) {
      await this.load(this.render(this.withheld().routes))
      return
    }
    await this.load(served)
    this.engineMatchesFile()
  }

  /**
   * Runs engine work one at a time: `apply`, `start`, `stop`, `revert` and a certificate retry each post
   * to the engine or rewrite its files, and two interleaved would apply out of order.
   */
  private exclusive<T>(work: () => Promise<T>): Promise<T> {
    const run = this.engineQueue.then(work)
    this.engineQueue = run.then(() => undefined, () => undefined)
    return run
  }

  /** Renders the current route table and applies it; the engine keeps serving on failure. */
  apply(options: { force?: boolean, isSync?: boolean } = {}): Promise<void> {
    return this.exclusive(() => this.applyNow(options))
  }

  private async applyNow(options: { force?: boolean, isSync?: boolean } = {}): Promise<void> {
    if (!this.config.enabled || !this.installed())
      return
    // Resolve first: publishing a route on a guess about where it dials is what the exposure rule prevents.
    await primeUpstreamResolutions(this.config)
    // Same preflight as `start()`, so DNS-01 on an older engine gets a reason, not Caddy's module error.
    await this.assertDns01Module()
    if (this.admin === null) {
      const stillThere = readAdmin(this.options.adminPath)
      if (stillThere === null)
        return
      this.admin = stillThere
    }

    const signature = this.syncSignature()
    const { blocked, routes } = this.withheld()
    const rendered = this.render(routes)
    const text = configText(rendered)
    if (options.force !== true && !this.engineDiffers && fs.existsSync(this.options.configPath) && fs.readFileSync(this.options.configPath, 'utf8') === text) {
      this.certificateSignature = signature
      this.lastError = blocked
      return
    }

    // Ask first, so a port a stranger holds names the pid to stop.
    await this.assertPortsFree(this.config.httpPort, this.config.httpsPort)
    // The verdict may have moved during the awaits above, and this configuration was built on the old one.
    if (this.withheld().blocked !== blocked)
      return this.applyNow(options)

    await this.load(rendered, options.force === true)

    // Only now is this the configuration: the boot file never holds a revision the engine refused.
    this.rememberConfig(text, options.isSync === true)
    this.engineMatchesFile()
    this.recordApplied(rendered)
    this.certificateSignature = signature
    // The reload made the engine forget unrouted names, so their stored pairs are safe to drop.
    const swept = sweepUnroutedCertificates(this.options.engineDir, this.config.routes)
    if (swept > 0)
      logger.info(`proxy:    dropped ${swept} certificate(s) for names no longer routed`)
    this.lastError = blocked
    if (blocked !== null)
      logger.error(`proxy:    not serving the panel's own routes — ${blocked}`)
    this.options.onStateChange()
  }

  /**
   * While the exposure rule blocks, the routes serving the panel wait; every other route keeps serving.
   * A configuration for a running engine leaves these out; a start is refused instead. Prime the
   * upstream names first.
   */
  private withheld(): { blocked: string | null, routes: Set<string> } {
    // By where each route really dials, too: a server entry can sit on the panel's own port.
    const dialing = this.config.enabled ? this.resolveRoutes().filter(({ upstream }) => upstream !== null && this.dialsThisPanel(upstream)) : []
    const blocked = this.options.exposureBlocked(dialing.map(({ route }) => route.host))
    if (blocked === null)
      return { blocked, routes: new Set() }
    return { blocked, routes: new Set([...panelServingRouteIds(this.config.routes, this.panelPorts()), ...dialing.map(({ route }) => route.id)]) }
  }

  private panelPorts(): number[] {
    return [this.options.control().port, this.options.settings.control.port]
  }

  private dialsThisPanel(dial: string): boolean {
    const endpoint = this.options.control()
    return dial === `${dialHost(endpoint.bindHost)}:${endpoint.port}` || dialsPanel(dial, this.panelPorts())
  }

  /** The names at which a configuration hands out the panel itself. Prime its upstreams first. */
  private documentPanelHosts(document: unknown): string[] {
    return documentUpstreams(document)
      .filter(({ dial }) => this.dialsThisPanel(dial))
      .flatMap(({ hosts }) => hosts.length > 0 ? hosts : ['any name'])
  }

  private primeDocument(document: unknown): Promise<void> {
    return primeUpstreams(documentUpstreams(document).map(({ dial }) => dial))
  }

  /** Why this configuration may not be served; `null` for one that leaves the panel out. */
  private documentBlocked(document: unknown): string | null {
    const hosts = this.documentPanelHosts(document)
    return hosts.length === 0 ? null : this.options.exposureBlocked(hosts)
  }

  /**
   * The names the running engine serves the panel at, or may: a post that timed out can still have
   * landed. After a revert or a refused apply the route table no longer has them.
   */
  servedPanelHosts(): string[] {
    return this.process.isRunning() ? this.possiblePanelHosts() : []
  }

  /** Reads the file only while the panel is unguarded, so the one-second tick stays cheap. */
  private servesUnguardedPanel(): boolean {
    return this.options.exposureBlocked(['any name']) !== null && this.servedPanelHosts().length > 0
  }

  private possiblePanelHosts(): string[] {
    return [...new Set([...this.documentPanelHosts(this.servedDocument()), ...this.postedPanelHosts])]
  }

  private servedDocument(): unknown {
    try {
      return JSON.parse(fs.readFileSync(this.options.configPath, 'utf8'))
    }
    catch {
      return null
    }
  }

  private assertExposable(blocked: string | null): void {
    if (blocked !== null)
      throw new DetailedError(blocked, { statusCode: 400, code: 'PROXY_EXPOSURE_BLOCKED' })
  }

  /**
   * The one way a configuration reaches a running engine. Judged here, with nothing awaited before the
   * post, and counted as possibly running until the engine definitely refuses it.
   */
  private async load(document: unknown, force = false): Promise<void> {
    this.assertExposable(this.documentBlocked(document))
    const differed = this.engineDiffers
    const added = this.documentPanelHosts(document).filter(host => !this.postedPanelHosts.has(host))
    this.engineDiffers = true
    for (const host of added) this.postedPanelHosts.add(host)
    try {
      await this.postConfiguration(document, force)
    }
    catch (error) {
      if (error instanceof DetailedError && error.code === 'PROXY_CONFIG_REJECTED') {
        this.engineDiffers = differed
        for (const host of added) this.postedPanelHosts.delete(host)
      }
      throw error
    }
  }

  private engineMatchesFile(): void {
    this.engineDiffers = false
    this.postedPanelHosts.clear()
    this.abandoned = null
  }

  /** Posts one rendered configuration and records a refusal in `lastError`, which `status()` shows. */
  private async postConfiguration(rendered: unknown, force = false): Promise<void> {
    // Caddy skips a `/load` identical to what it runs unless told to revalidate, which is what a
    // forced apply is for.
    const headers = force ? { 'cache-control': 'must-revalidate' } : undefined
    const result = await this.request('POST', '/load', rendered, headers).catch((error: unknown) => {
      this.lastError = `the engine did not accept the configuration: ${errorMessage(error)}`
      throw new DetailedError(this.lastError, { statusCode: 502, code: 'ENGINE_UNREACHABLE' })
    })
    if (result.status >= 400) {
      this.lastError = engineMessage(result.body) ?? `the engine rejected the configuration (HTTP ${result.status})`
      throw new DetailedError(this.lastError, { statusCode: 400, code: 'PROXY_CONFIG_REJECTED' })
    }
  }

  /** Advances `previous.json` only for a configuration the engine accepted. */
  private rememberConfig(text: string, isSync: boolean): void {
    const settings = JSON.stringify(this.config)
    // A server that went to sleep or a new certificate is no change of the owner's to go back on.
    const isOwnersChange = !isSync || (this.appliedSettings ?? settings) !== settings
    this.appliedSettings = settings
    // 0600: the generated configuration carries the DNS-01 challenge password in
    // cleartext, because the engine has to read it. The engine runs as this user.
    const current = fs.existsSync(this.options.configPath) ? fs.readFileSync(this.options.configPath, 'utf8') : null
    // The same revision applied again must not push out the one a revert goes back to.
    if (isOwnersChange && current !== null && current !== text)
      writeFileAtomic(this.options.previousConfigPath, current, { mode: 0o600 })
    writeFileAtomic(this.options.configPath, text, { mode: 0o600 })
  }

  private recordApplied(rendered: Record<string, unknown>): void {
    this.forgetEngineFacts()
    recordApplied(this.options.stateDir, this.config, rendered)
  }

  /** Everything `render()` reads that moves without a config save: certificate state and live upstreams. */
  private syncSignature(): string {
    // The exposure verdict is part of it: a password that goes away (a restore of the secrets) must
    // take the panel's routes off a running engine without waiting for a route change.
    const resolved = this.resolveRoutes()
    return resolved
      .map(({ route, status, upstream, upstreamTls, skipVerify, onDemand }) => `${route.id}:${this.certificateFor(route).state}:${status}:${upstream ?? ''}:${upstreamTls}:${skipVerify === true}:${onDemand?.asleep ?? ''}`)
      .concat(Object.values(this.gateInput([...this.config.routes, ...resolved]) ?? {}).slice(0, 2).join(':'))
      .concat(this.withheld().blocked === null ? [] : ['exposure-blocked'])
      .concat(this.servesUnguardedPanel() ? [SERVES_UNGUARDED_PANEL] : [])
      .join('|')
  }

  /** Re-applies when what the config was built from moved (a new certificate, an upstream up or down). A call during a pass joins it. */
  sync(): Promise<void> {
    if (this.syncing === null) {
      this.syncing = this.syncNow().finally(() => {
        this.syncing = null
      })
    }
    return this.syncing
  }

  private async syncNow(): Promise<void> {
    if (!this.config.enabled) {
      // A stop that failed when the proxy was switched off left the engine serving.
      if (this.process.isRunning() && Date.now() >= this.nextSyncAttemptAt) {
        await this.stopIfDisabled().then(
          // A process that outlived its stop is a failure too, or every tick would wait out the grace period.
          () => this.process.isRunning() ? this.syncFailed(new Error('the engine did not stop')) : this.syncSucceeded(),
          (error: unknown) => this.syncFailed(error),
        )
      }
      return
    }
    if (!this.installed())
      return
    // Refresh on the background tick. Status rendering itself never opens a connection.
    const state = this.facts.read().state
    if (state?.proof && !state.lastExit && Date.now() - this.process.verifiedAt(state.proof.key) >= 15_000) {
      if (!await this.process.live().catch(() => false) && !this.servesUnguardedPanel())
        return
    }
    // An engine that lost its nanny does not read as running, but it still serves.
    if (this.status().state !== 'running' && !this.servesUnguardedPanel())
      return
    // Resolve first: the signature embeds the exposure verdict.
    await primeUpstreamResolutions(this.config)
    // `null`: no apply has succeeded in this process, which is a reason to apply, not a baseline to adopt.
    const signature = this.syncSignature()
    if (signature === this.certificateSignature && !this.engineDiffers)
      return
    if (signature === this.abandoned)
      return
    this.abandoned = null
    const unguarded = signature.includes(SERVES_UNGUARDED_PANEL)
    if (unguarded && !this.sawUnguarded)
      this.nextSyncAttemptAt = 0
    this.sawUnguarded = unguarded
    // Back off: the tick is one second, and a stuck failure would otherwise post every tick.
    if (Date.now() < this.nextSyncAttemptAt)
      return
    try {
      await this.apply({ isSync: true })
      if (this.servesUnguardedPanel())
        throw new Error('the engine still serves the control panel, which nothing guards — stop the reverse proxy')
      this.certificateSignature = signature
      this.syncSucceeded()
    }
    catch (error) {
      this.syncFailed(error)
      // Past the cap, stop retrying until the signature changes; an unguarded panel is never given up on.
      if (this.syncFailures >= SYNC_MAX_FAILURES && !unguarded)
        this.abandoned = signature
    }
  }

  private syncSucceeded(): void {
    this.syncFailures = 0
    this.nextSyncAttemptAt = 0
  }

  private syncFailed(error: unknown): void {
    const message = errorMessage(error)
    this.syncFailures += 1
    this.nextSyncAttemptAt = Date.now() + Math.min(SYNC_RETRY_MAX_MS, SYNC_RETRY_BASE_MS * 2 ** (this.syncFailures - 1))
    // Logged when the message changes, so a stuck route neither floods the log nor goes quiet.
    if (message !== this.lastSyncError) {
      this.lastSyncError = message
      logger.warn(`proxy:    could not bring the engine in line with the settings: ${message}`)
    }
    if (this.lastError !== message)
      this.recordError(message)
  }

  /** Puts back the last applied configuration and keeps the rejected one as previous, so a revert is revertible. */
  revert(): Promise<void> {
    return this.exclusive(() => this.revertNow())
  }

  private async revertNow(): Promise<void> {
    if (!fs.existsSync(this.options.previousConfigPath)) {
      throw new DetailedError('there is no earlier engine configuration to go back to', { statusCode: 400, code: 'PROXY_NO_PREVIOUS' })
    }
    const current = fs.existsSync(this.options.configPath) ? fs.readFileSync(this.options.configPath, 'utf8') : null
    const previous = fs.readFileSync(this.options.previousConfigPath, 'utf8')

    const admin = this.admin ?? readAdmin(this.options.adminPath)
    if (admin === null)
      throw new DetailedError('the proxy engine is not running', { statusCode: 400, code: 'ENGINE_NOT_RUNNING' })
    this.admin = admin
    // The admin block is the current one, not the stored one: on Windows the admin port is chosen
    // per start, and a revision from an earlier run would move the engine off the port the panel uses.
    const restored = { ...(JSON.parse(previous) as Record<string, unknown>), admin: adminBlock(admin) }
    // The gates `apply()` passes: a stored revision may serve the panel at a name the route table no
    // longer has, or bind a port a stranger took since. The exposure rule last, right before the post.
    await this.primeDocument(restored)
    await this.assertPortsFree(...boundPorts(restored))
    this.assertExposable(this.withheld().blocked)
    this.assertGuarded(restored)

    await this.load(restored)

    // 0600: the configuration carries the DNS-01 challenge password.
    writeFileAtomic(this.options.configPath, `${JSON.stringify(restored, null, 2)}\n`, { mode: 0o600 })
    this.engineMatchesFile()
    // The record follows the engine: stale ports would refuse our own engine and admit a stranger.
    this.recordApplied(restored)
    if (current === null)
      fs.rmSync(this.options.previousConfigPath, { force: true })
    else writeFileAtomic(this.options.previousConfigPath, current, { mode: 0o600 })
    this.lastError = null
    this.options.onStateChange()
  }

  /** An earlier configuration may be from before a route asked for a sign-in: nobody would see it open again. */
  private assertGuarded(document: unknown): void {
    const text = JSON.stringify(document)
    const served = new Set(documentUpstreams(document).flatMap(({ hosts }) => hosts.map(routeHostKey)))
    const routes = this.engineRoutes()
    const gate = this.gateInput(routes)
    const open = routes.filter(route => served.has(routeHostKey(route.host)) && guardHandlers(route, gate).some(handler => !text.includes(JSON.stringify(handler))))
    if (open.length > 0)
      throw new DetailedError(`the earlier configuration does not guard ${[...new Set(open.map(({ host }) => host))].join(', ')} as its route now asks — change the routes instead`, { statusCode: 409, code: 'PROXY_EXPOSURE_BLOCKED' })
  }

  /**
   * The engine configuration for the route table. A route that cannot be built is left out (its view
   * says why), so one broken route never takes every other hostname dark.
   */
  private render(exclude?: ReadonlySet<string>): Record<string, unknown> {
    const routes = this.engineRoutes(exclude)
    return renderCaddyConfig({
      config: this.config,
      admin: this.admin ?? unixAdmin(this.options.stateDir),
      engineDir: this.options.engineDir,
      manual: this.certificates.manualPairs(),
      acme: this.acmeAccount(routes),
      dns01: this.dns01Input(routes),
      gate: this.gateInput(routes),
      visitsFile: host => visitsFile(this.visitsDir, host),
      routes,
    })
  }

  /** The ACME account, and the names it may issue for: only the public ones. */
  private acmeAccount(routes: readonly ProxyUpstreamRoute[]): { email: string, staging: boolean, subjects: string[] } {
    return {
      email: this.config.email.trim(),
      staging: this.config.staging,
      subjects: routes.filter(route => route.tls === 'auto' && isPublicHost(route.host)).map(route => route.host),
    }
  }

  /** Why a candidate table would leave out a route the save adds or changes; a route that broke later must not block an unrelated edit. */
  routeProblems(candidate: ProxyConfig): string[] {
    const before = new Map(this.config.routes.map(route => [route.id, JSON.stringify(route)]))
    return this.resolveRoutes(candidate.routes)
      .filter(view => view.status === 'error' && before.get(view.route.id) !== JSON.stringify(view.route))
      .map(view => view.message ?? `"${view.route.id}" cannot be routed`)
  }

  private resolveRoutes(table: readonly ProxyRoute[] = this.config.routes): ResolvedRoute[] {
    return resolveRoutes(table, {
      control: this.options.control,
      resolveServer: this.options.resolveServer,
      hasUploadedPair: host => this.certificates.bestCover(host) !== null,
      certificateFor: route => this.certificateFor(route),
    })
  }

  private engineRoutes(exclude?: ReadonlySet<string>): ProxyUpstreamRoute[] {
    return engineRoutes(
      this.resolveRoutes(this.config.routes.filter(route => exclude?.has(route.id) !== true)),
      route => this.certificateFor(route),
    )
  }

  /**
   * Every route, with the upstream resolved live. A route whose entry is stopped
   * is reported, not silently dropped: the panel says why the hostname is dark.
   */
  routeViews(): ProxyRouteView[] {
    return this.resolveRoutes().map(({ route, status, upstream, message }) => ({
      route,
      status,
      upstream,
      message,
      certificate: this.certificateFor(route),
    }))
  }

  view(): ProxyView {
    return {
      config: this.config,
      engine: this.engineStatus(),
      engines: proxyEngineInfos(),
      status: this.status(),
      routes: this.routeViews(),
      certificates: this.certificateViews(),
      dnsAccounts: this.options.listDnsAccounts?.() ?? [],
    }
  }

  // ---------------------------------------------------------------------- engine

  installed(): boolean {
    return this.binary.installed()
  }

  engineStatus(): ProxyEngineStatus {
    return engineStatus(this.config.engine, this.enginePath, this.facts.read())
  }

  /** Drops the engine facts, so the next frame reads what a lifecycle step just changed. */
  forgetEngineFacts(): void {
    this.facts.forget()
  }

  /**
   * Downloads a release from the engine's build service; an empty `version` asks for the current one.
   * Refused while the engine runs: Windows will not replace a running executable.
   */
  async install(version = ''): Promise<ProxyEngineStatus> {
    const record = await this.binary.install(version, () => this.process.isRunning())
    this.forgetEngineFacts()
    logger.info(`proxy:    installed ${this.engine.info.label} ${record.version} (${Math.round(record.bytes / 1024 / 1024)} MB)`)
    this.options.onStateChange()
    return this.engineStatus()
  }

  /** Runs `version` once and reports what the installed binary actually is. */
  async probeEngineVersion(): Promise<string | null> {
    return this.binary.probeVersion()
  }

  /** The modules the installed binary carries, or `null` when it cannot say. */
  async installedModules(): Promise<Set<string> | null> {
    return this.binary.installedModules()
  }

  private async assertDns01Module(): Promise<void> {
    if (this.config.dns01.enabled)
      await this.binary.assertDns01Module()
  }

  // -------------------------------------------------------------------- start/stop

  start(): Promise<void> {
    return this.exclusive(() => this.startNow())
  }

  private async startNow(): Promise<void> {
    const config = this.config
    if (!config.enabled)
      throw new DetailedError('the reverse proxy is switched off', { statusCode: 400, code: 'PROXY_DISABLED' })
    // Before the verdict, for the same reason `apply` does it: the predicate must have the answer.
    await primeUpstreamResolutions(config)
    this.assertExposable(this.withheld().blocked)
    if (!this.installed()) {
      throw new DetailedError('the proxy engine is not installed yet', { statusCode: 400, code: 'ENGINE_MISSING' })
    }
    await this.assertDns01Module()
    if (await this.process.live()) {
      const admin = readAdmin(this.options.adminPath)
      if (admin === null) {
        throw new DetailedError('the engine is already running but its admin endpoint is unknown — stop it first', { statusCode: 409, code: 'ENGINE_ALREADY_RUNNING' })
      }
      this.admin = admin
      await this.applyNow()
      return
    }

    await this.binary.assertIntegrity()
    await this.assertPortsFree(config.httpPort, config.httpsPort)

    const admin = await (this.options.chooseAdmin?.() ?? chooseAdmin(this.options.stateDir))
    // Asked again after the awaits above: this renders every route, the panel's own included.
    this.assertExposable(this.withheld().blocked)
    this.admin = admin
    const signature = this.syncSignature()
    const rendered = this.render()
    ensureStateDir(this.options.engineDir, 0o700)
    // The engine boots from this file; `previous.json` advances only once it is accepted, and a failed
    // start puts back what was there.
    const text = configText(rendered)
    const servedBefore = fs.existsSync(this.options.configPath) ? fs.readFileSync(this.options.configPath, 'utf8') : null
    writeFileAtomic(this.options.configPath, text, { mode: 0o600 })
    writeFileAtomic(this.options.adminPath, `${JSON.stringify(admin)}\n`, { mode: 0o600 })
    // Until it answers it may run this while the file is put back; a stop that works settles it.
    this.engineDiffers = true
    for (const host of this.documentPanelHosts(rendered)) this.postedPanelHosts.add(host)

    const run = { configPath: this.options.configPath, engineDir: this.options.engineDir, admin }
    this.process.launch({ command: this.enginePath, args: this.engine.runArgs(run), cwd: this.options.engineDir, env: this.engine.env(run) }, () => {
      // A stale admin.json would have the next apply() reach for a dead socket. An engine that outlived its
      // nanny still answers there, and may have to be corrected.
      if (!this.process.isRunning()) {
        this.admin = null
        fs.rmSync(this.options.adminPath, { force: true })
      }
      this.forgetEngineFacts()
      this.options.onStateChange()
    })

    const ready = await this.waitReady()
    if (!ready) {
      // The specific cause wins: a nanny that never spawned already recorded why.
      const failure = this.process.launchError ?? `the engine did not answer on its admin endpoint within ${Math.round(READY_TIMEOUT_MS / 1000)}s: ${this.process.logTail()}`
      await this.stopNow().catch(() => undefined)
      if (servedBefore === null)
        fs.rmSync(this.options.configPath, { force: true })
      else
        writeFileAtomic(this.options.configPath, servedBefore, { mode: 0o600 })
      this.lastError = failure
      throw new DetailedError(failure, { statusCode: 502, code: 'ENGINE_NOT_READY' })
    }
    if (this.process.state()?.proof)
      await this.process.live()
    if (servedBefore !== null && servedBefore !== text)
      writeFileAtomic(this.options.previousConfigPath, servedBefore, { mode: 0o600 })
    this.engineMatchesFile()
    this.recordApplied(rendered)
    this.certificateSignature = signature
    this.appliedSettings = JSON.stringify(this.config)
    this.lastError = null
    this.forgetEngineFacts()
    logger.info(`proxy:    ${this.engine.info.label} serving on :${this.config.httpPort} and :${this.config.httpsPort}`)
    this.options.onStateChange()
  }

  /** Stops the engine; the nanny holds its pipes, so the child is signalled by pid first. */
  stop(): Promise<void> {
    return this.exclusive(() => this.stopNow())
  }

  private async stopNow(): Promise<void> {
    const state = this.process.state()
    if (state !== null)
      await this.process.terminate(state)

    this.process.forget()
    this.admin = null
    this.engineMatchesFile()
    this.certificates.invalidate()
    this.certificateSignature = null
    // The failure described the run that just ended.
    this.lastError = null
    fs.rmSync(nannySpecPath(this.options.stateDir, PROXY_ID), { force: true })
    fs.rmSync(this.options.adminPath, { force: true })
    fs.rmSync(appliedRecordPath(this.options.stateDir), { force: true })
    this.forgetEngineFacts()
    this.options.onStateChange()
  }

  /** The panel never owns the engine's lifetime, so a shutdown leaves it serving. */
  dispose(): void {
    this.process.dispose()
  }

  private assertPortsFree(...ports: number[]): Promise<void> {
    return assertPortsFree(this.options.stateDir, ...ports)
  }

  // ----------------------------------------------------------------------- admin

  private request(method: string, urlPath: string, body?: unknown, extraHeaders: Record<string, string> = {}): Promise<{ status: number, body: string }> {
    if (this.admin === null)
      return Promise.reject(new DetailedError('the proxy engine is not running', { statusCode: 400, code: 'ENGINE_NOT_RUNNING' }))
    return adminRequest(this.admin, method, urlPath, body, extraHeaders)
  }

  private waitReady(): Promise<boolean> {
    return this.options.waitReady?.() ?? this.process.waitReady(() => this.request('GET', '/config/'))
  }
}
