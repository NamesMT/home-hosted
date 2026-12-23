import type { ChildProcess } from 'node:child_process'
import type { GlobalSettingsStore } from '#src/config/settings'
import type { ProxyAdminTransport, ProxyEngine } from '#src/providers/proxy'
import type { ChallengeAccount } from '#src/services/acme-challenge'
import type { ControlEndpoint } from '#src/services/control-server'
import type { ServedCertificate } from '#src/services/proxy-certificates/certificates'
import type { ProxyConfigInput, ProxyUpstreamRoute } from '#src/services/proxy-config'
import type {
  ProxyCertificateState,
  ProxyCertificateView,
  ProxyConfig,
  ProxyDnsAccountView,
  ProxyEngineStatus,
  ProxyPatch,
  ProxyRoute,
  ProxyRouteStatus,
  ProxyRouteView,
  ProxyRunState,
  ProxyStatus,
  ProxyView,
} from '#src/shared/contracts'
import type { DnsAccountCheck } from '#src/shared/proxy-validate'
import { Buffer } from 'node:buffer'
import { spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { DetailedError } from '@namesmt/utils'
import { type } from 'arktype'
import { writeFileAtomic } from '#src/helpers/atomic'
import { dialHost } from '#src/helpers/bind'
import { logger } from '#src/helpers/logger'
import { dataRoot, ensureStateDir, projectDir, proxyChallengeAuthPath } from '#src/helpers/paths'
import { nannyLaunch } from '#src/helpers/runtime'
import { ddnsProvider } from '#src/providers/ddns'
import { normalizeHost } from '#src/providers/ddns/types'
import { splitHost } from '#src/providers/ddns/zone'
import {
  HEARTBEAT_STALE_MS,
  inspectNanny,
  nannyEntryPoint,
  nannyIsAlive,
  nannySpecPath,
  nannyStatePath,
  readNannyState,
  sweepNannySpecs,
  usesNannyProof,
  writeNannySpec,
} from '#src/providers/nanny'
import { isPortFree, isProcessAlive, listPortHolders, terminatePids } from '#src/providers/port'
import { processCarriesServerId } from '#src/providers/proc'
import { proxyEngine, proxyEngineInfos } from '#src/providers/proxy'
import { adminRequest, engineMessage } from '#src/providers/proxy/admin'
import { dialsPanel, primeUpstreamResolutions } from '#src/services/exposure'
import { CertificateDesk } from '#src/services/proxy-certificates/certificates'
import { adminBlock, boundPorts, FALLBACK_NAME, renderCaddyConfig } from '#src/services/proxy-config'
import { groupDns01Policies } from '#src/services/proxy-dns01'
import { errorMessage } from '#src/shared/error-message'
import { lazy } from '#src/shared/lazy'
import { canonicalRoutePath, isPublicHost, routeHostKey, routeKey, upstreamTarget } from '#src/shared/proxy-form'

/** The engine is not a server entry, but it borrows the nanny's shape. */
const PROXY_ID = 'proxy'
/** A failing `sync()` re-apply backs off from this, doubling to the cap, then stops retrying. */
const SYNC_RETRY_BASE_MS = 2_000
const SYNC_RETRY_MAX_MS = 5 * 60_000
const SYNC_MAX_FAILURES = 8

const READY_TIMEOUT_MS = 20_000
/** How long the engine facts the state frame reads stay trusted; every lifecycle step drops them. */
const ENGINE_FACTS_TTL_MS = 5_000
const READY_POLL_MS = 250
const DOWNLOAD_TIMEOUT_MS = 15 * 60 * 1000

const ENGINE_COMMAND_TIMEOUT_MS = 10_000

/** The module the panel's DNS-01 configuration names; the engine must carry it. */
const DNS01_MODULE = 'dns.providers.acmeproxy'

/**
 * What the panel recorded when it installed the engine. `digest` (sha256) is checked before every
 * start; no record (no `engine.json`) means a custom build, which is not checked.
 */
const engineRecordSchema = lazy(() => type({
  'engine': 'string',
  'version': 'string',
  'source': '"downloaded" | "custom"',
  'url': 'string',
  'bytes': 'number',
  'installedAt': 'number',
  'digest?': '/^sha256:[0-9a-f]{64}$/',
}).onUndeclaredKey('reject'))
export type EngineRecord = typeof engineRecordSchema.infer

/** Basic credentials the engine uses to reach the panel's loopback-only DNS-01 endpoint; 0600. */
const challengeAuthSchema = lazy(() => type({
  username: 'string >= 1',
  password: 'string >= 1',
}).onUndeclaredKey('reject'))
export type ChallengeAuth = typeof challengeAuthSchema.infer

interface ResolvedRoute {
  route: ProxyRoute
  status: ProxyRouteStatus
  upstream: string | null
  /** The upstream speaks TLS, so the engine must not dial it in cleartext. */
  upstreamTls: boolean
  /** Its certificate is not verified — the panel's own listener, or the route's opt-in. */
  skipVerify?: boolean
  message: string | null
}

/**
 * The ports the engine actually bound. `null` means the document did not listen there, which is not
 * the same as configured: treating it as bound admits a stranger standing on that port.
 */
const appliedRecordSchema = lazy(() => type({
  httpPort: '1 <= number.integer <= 65535 | null',
  httpsPort: '1 <= number.integer <= 65535 | null',
  at: 'number',
}).onUndeclaredKey('reject'))

/** How the panel reaches a running engine; kept beside the nanny's state so a new panel finds it. */
const adminRecordSchema = lazy(() => type({
  kind: '"unix" | "tcp"',
  path: 'string = ""',
  host: 'string = ""',
  port: 'number = 0',
  origin: 'string = ""',
}).onUndeclaredKey('reject'))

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
  /** JSONL directory the nanny writes into; the panel's own `.hh/.logs`. */
  logDir: string
  /** Where the uploaded PEM pairs live, one `<id>.crt.pem`/`<id>.key.pem` per entry. */
  tlsDir: string
  /** The live control listener, read lazily — it is created after this service. */
  control: () => ControlEndpoint
  /** `null`: the pair is unknown; a null `url`: it exists but is not up. */
  resolveServer: (workspaceId: string, serverId: string) => { url: string | null, message: string | null } | null
  /** Test seams: the lifecycle steps that wait on a real engine. */
  waitReady?: () => Promise<boolean>
  chooseAdmin?: () => Promise<ProxyAdminTransport>
  /** How long a stop waits for SIGTERM before escalating; shortened in tests. */
  stopGraceMs?: number
  /** `null` means no account claims the name, so the challenge is refused rather than guessed at. */
  resolveDnsAccount?: (workspaceId: string, accountId: string) => { provider: string, credentials: Record<string, string> | null } | null
  listDnsAccounts?: () => ProxyDnsAccountView[]
  defaultWorkspaceId?: () => string
  /** Injected so the exposure rule keeps its one home in `exposure.ts`. */
  exposureBlocked: () => string | null
  onStateChange: () => void
}

/**
 * The panel-wide reverse proxy, run under a nanny so a panel restart never drops the public socket.
 * Configuration goes through the atomic `POST /load`, so one that fails leaves the running one.
 */
/** What `status()` and `engineStatus()` read from disk, held for `ENGINE_FACTS_TTL_MS`: the frame asks every second. */
interface EngineFacts {
  at: number
  installed: boolean
  binary: { isFile: boolean, size: number } | null
  record: EngineRecord | null
  applied: { httpPort: number | null, httpsPort: number | null } | null
  state: ReturnType<typeof readNannyState>
  nannyAlive: boolean
  /** The admin socket `adminPresent` answers for; another one is read afresh. */
  adminPath: string | null
  adminPresent: boolean
}

export class ProxyService {
  private nanny: ChildProcess | null = null
  private admin: ProxyAdminTransport | null = null
  private lastError: string | null = null

  /** The installed binary's modules, read once per process; an install clears it. */
  private moduleCache: Set<string> | null = null
  private nannyError: string | null = null
  /** What the last apply was built from — certificates and upstreams — so a change re-applies once. */
  private certificateSignature: string | null = null

  private readonly certificates: CertificateDesk

  constructor(private readonly options: ProxyServiceOptions) {
    this.certificates = new CertificateDesk({
      tlsDir: options.tlsDir,
      stateDir: options.stateDir,
      logDir: options.logDir,
      engineDir: options.engineDir,
      settings: options.settings,
      config: () => this.config,
      onChanged: () => {
        // A pair changed: the next apply is built from a different signature.
        this.certificateSignature = null
        this.options.onStateChange()
      },
    })
  }

  get config(): ProxyConfig {
    return this.options.settings.proxy
  }

  saveCertificate(id: string, label: string, certificate: string, privateKey: string): { ok: boolean, error?: string } {
    const saved = this.certificates.saveCertificate(id, label, certificate, privateKey)
    // A saved pair can cover a route that could not get a certificate, so the apply is rebuilt.
    if (saved.ok)
      this.certificateSignature = null
    return saved
  }

  /** Removes a pair — refused while a route still serves it. */
  clearCertificate(id: string): void {
    this.certificates.clearCertificate(id)
    this.certificateSignature = null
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
    return path.join(this.options.binDir, this.engine.binaryName(process.platform))
  }

  panelHosts(): string[] {
    return this.config.routes.filter(route => route.enabled && route.target === 'panel').map(route => route.host)
  }

  challengeAuth(): ChallengeAuth {
    const file = this.options.challengeAuthPath ?? proxyChallengeAuthPath
    try {
      const parsed = challengeAuthSchema(JSON.parse(fs.readFileSync(file, 'utf8')))
      if (!(parsed instanceof type.errors))
        return parsed
    }
    catch {
      // Absent or unreadable: a fresh pair below is the answer either way.
    }
    const auth: ChallengeAuth = {
      username: 'hh',
      password: randomBytes(24).toString('base64url'),
    }
    ensureStateDir(path.dirname(file), 0o700)
    writeFileAtomic(file, `${JSON.stringify(auth, null, 2)}\n`, { mode: 0o600 })
    return auth
  }

  /** The DNS-01 renderer input: one policy per account, since an engine policy carries one provider. */
  private dns01Input(routes: readonly ProxyUpstreamRoute[]): ProxyConfigInput['dns01'] {
    if (!this.config.dns01.enabled)
      return undefined
    const endpoint = this.options.control()
    const auth = this.challengeAuth()

    const policies = groupDns01Policies(routes, host => this.resolveAccount(host))

    return {
      resolvers: this.config.dns01.resolvers,
      // The bound address: for a specific bind, `127.0.0.1` refuses.
      endpoint: `${endpoint.protocol}://${dialHost(endpoint.bindHost)}:${endpoint.port}/_acme`,
      username: auth.username,
      password: auth.password,
      policies,
    }
  }

  private workspaceOf(route: ProxyRoute): string {
    if (route.workspace.length > 0)
      return route.workspace
    return this.options.defaultWorkspaceId?.() ?? ''
  }

  /** A bare id is the route's own workspace; `<workspace>/<id>` crosses into another one. */
  private dnsAccountRef(route: ProxyRoute | undefined): { owner: string, accountId: string, provider: string } | null {
    if (route === undefined)
      return null
    const named = route.dnsAccount.trim()
    if (named.length === 0)
      return null
    const workspaceId = this.workspaceOf(route)
    if (workspaceId.length === 0)
      return null
    const [owner, accountId] = named.includes('/') ? named.split('/', 2) : [workspaceId, named]
    const resolved = this.options.resolveDnsAccount?.(owner ?? '', accountId ?? '')
    if (resolved === undefined || resolved === null)
      return null
    return { owner: owner ?? '', accountId: accountId ?? '', provider: resolved.provider }
  }

  private routeForHost(host: string): ProxyRoute | undefined {
    return this.config.routes.find(route => route.enabled && routeHostKey(route.host) === host)
  }

  /**
   * An explicit `dnsAccount` wins; an empty one falls back to the only account any route names, never
   * to a guess among several, because writing the wrong zone fails silently.
   */
  challengeAccount(fqdn: string): ChallengeAccount | null {
    const host = fqdn.startsWith('_acme-challenge.')
      ? fqdn.slice('_acme-challenge.'.length)
      : fqdn
    return this.resolveAccount(normalizeHost(host))
  }

  private resolveAccount(host: string): ChallengeAccount | null {
    // Off means nothing answers: this lookup is the last gate before a record is written.
    if (!this.config.dns01.enabled)
      return null
    // A local-only name uses the engine's own CA and must never reach a provider.
    if (!isPublicHost(host))
      return null
    if (this.options.resolveDnsAccount === undefined)
      return null
    const route = this.routeForHost(host)
    if (route === undefined)
      return null

    const named = this.dnsAccountRef(route)
    if (named !== null)
      return this.accountOf(named.owner, named.accountId)

    // One account named anywhere answers for names in its zones; several is ambiguous.
    const declared = new Map<string, { owner: string, accountId: string }>()
    for (const entry of this.config.routes) {
      if (!entry.enabled)
        continue
      const ref = this.dnsAccountRef(entry)
      if (ref !== null)
        declared.set(`${ref.owner}/${ref.accountId}`, { owner: ref.owner, accountId: ref.accountId })
    }
    if (declared.size === 1) {
      const only = [...declared.values()][0]!
      return this.accountZonesCover(only.owner, only.accountId, host) ? this.accountOf(only.owner, only.accountId) : null
    }
    if (declared.size > 1)
      return null

    // No route names one: the panel's only usable account is what "Automatic" means.
    const usable = (this.options.listDnsAccounts?.() ?? []).filter(entry => entry.writesTxt && entry.hasCredentials)
    if (usable.length !== 1)
      return null
    const only = usable[0]!
    return this.accountZonesCover(only.workspace, only.account, host) ? this.accountOf(only.workspace, only.account) : null
  }

  /**
   * True when `host` sits in a zone the account is known to hold: one of its Dynamic DNS hostnames'
   * zones, or the zone of a route that names it explicitly.
   */
  private accountZonesCover(owner: string, accountId: string, host: string): boolean {
    const listed = (this.options.listDnsAccounts?.() ?? []).find(entry => entry.workspace === owner && entry.account === accountId)
    const zones = new Set(listed?.zones ?? [])
    for (const route of this.config.routes) {
      const ref = route.enabled ? this.dnsAccountRef(route) : null
      if (ref !== null && ref.owner === owner && ref.accountId === accountId)
        zones.add(splitHost(route.host).zone)
    }
    return [...zones].some(zone => host === zone || host.endsWith(`.${zone}`))
  }

  private accountOf(workspaceId: string, accountId: string): ChallengeAccount | null {
    const found = this.options.resolveDnsAccount?.(workspaceId, accountId)
    if (found === undefined || found === null || found.credentials === null)
      return null
    return { workspaceId, accountId, provider: found.provider, credentials: found.credentials }
  }

  /** What a route's `dnsAccount` refers to, for the save-time check. */
  checkDnsAccount(reference: string, workspaceId = ''): DnsAccountCheck | null {
    const named = reference.trim()
    if (named.length === 0)
      return null
    // Read exactly as the challenge path reads it, so a name is checked where it is used.
    const owner = named.includes('/') ? named.split('/', 2)[0] ?? '' : workspaceId.length > 0 ? workspaceId : this.options.defaultWorkspaceId?.() ?? ''
    const accountId = named.includes('/') ? named.split('/', 2)[1] ?? '' : named
    const found = this.options.resolveDnsAccount?.(owner, accountId)
    if (found === undefined || found === null)
      return null
    return {
      provider: found.provider,
      writesTxt: ddnsProvider(found.provider)?.challenge !== undefined,
      hasCredentials: found.credentials !== null,
    }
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
    this.admin = this.readAdmin()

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
    const blocked = this.options.exposureBlocked()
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

    const live = await this.live().catch((error: unknown) => {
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
    if (this.config.enabled || !this.engineRunning())
      return false
    logger.info('proxy:    the reverse proxy is switched off — stopping its running engine')
    await this.stop()
    return true
  }

  /** Any live process from the binary; unlike `live()` it ignores the heartbeat, so an orphaned child counts. */
  private engineRunning(): boolean {
    const state = this.engineState()
    if (state === null)
      return false
    return [state.nannyPid, state.childPid].some(pid => pid !== null && pid > 0 && isProcessAlive(pid))
  }

  private engineState(): ReturnType<typeof readNannyState> {
    const state = readNannyState(nannyStatePath(this.options.stateDir, PROXY_ID))
    return state !== null && state.serverId === PROXY_ID ? state : null
  }

  private verified: { key: string, at: number } | null = null

  private async live(): Promise<boolean> {
    const state = this.engineState()
    if (state === null)
      return false
    const status = await inspectNanny(state, PROXY_ID, { statePath: nannyStatePath(this.options.stateDir, PROXY_ID) })
    if (state.proof)
      this.verified = status === 'live' ? { key: state.proof.key, at: Date.now() } : null
    if (status === 'unknown' || status === 'orphan')
      throw new DetailedError('Cannot verify the existing proxy engine. Its record was kept.', { statusCode: 409, code: 'ENGINE_BUSY' })
    return status === 'live'
  }

  status(): ProxyStatus {
    const config = this.config
    const base: ProxyStatus = {
      state: 'off',
      pid: null,
      urls: [],
      certExpiryDays: null,
      since: null,
      lastError: null,
    }
    if (!config.enabled)
      return base

    // The ports the engine bound, not the configured ones. No record falls back to config; a `null` port
    // advertises no URL, since the page links these.
    const facts = this.facts()
    const applied = facts.applied
    const boundPortsNow = (port: number | null | undefined, configured: number): number | null =>
      port === undefined ? configured : port
    // 127.0.0.1, not `localhost`: a resolver answering ::1 first makes a working engine look dead.
    const urls: string[] = []
    const httpPort = boundPortsNow(applied === null ? undefined : applied.httpPort, config.httpPort)
    if (httpPort !== null)
      urls.push(`http://127.0.0.1:${httpPort}`)
    const httpsPort = boundPortsNow(applied === null ? undefined : applied.httpsPort, config.httpsPort)
    if (httpsPort !== null)
      urls.push(`https://127.0.0.1:${httpsPort}`)
    // The engine's own CA is excluded: its leaves are always hours from expiry.
    const certExpiryDays = this.certificates.certSnapshot().days
    if (!facts.installed)
      return { ...base, state: 'stopped', urls, certExpiryDays, lastError: 'the proxy engine is not installed' }

    const state = facts.state
    if (state === null || state.serverId !== PROXY_ID || state.nannyPid <= 0 || state.lastExit !== undefined || !facts.nannyAlive) {
      const lastExit = state?.lastExit
      const detail = lastExit === undefined
        ? null
        : `the engine exited with ${lastExit.signal === null ? `code ${lastExit.code}` : `signal ${lastExit.signal}`}`
      const lastError = this.lastError ?? detail
      return { ...base, state: lastError === null ? 'stopped' : 'error', urls, certExpiryDays, lastError }
    }
    const verifiedAt = state.proof
      ? (this.verified?.key === state.proof.key ? this.verified.at : 0)
      : state.heartbeatAt
    if ((usesNannyProof(state) && !state.proof) || Date.now() - verifiedAt > HEARTBEAT_STALE_MS)
      return { ...base, state: 'error', urls, certExpiryDays, pid: state.childPid, since: state.startedAt, lastError: 'the engine stopped answering (its nanny is gone)' }

    const identity = { pid: state.childPid ?? state.nannyPid, since: state.startedAt, certExpiryDays }
    if (this.admin === null)
      return { ...base, state: 'starting', urls, ...identity, lastError: this.lastError }
    // A nanny that outlived its child leaves a state file behind for a moment; the
    // admin endpoint is the thing we would actually talk to.
    if (this.admin.kind === 'unix' && !this.facts(this.admin.path).adminPresent)
      return { ...base, state: 'error', urls, ...identity, lastError: this.lastError ?? 'the engine is not answering on its admin endpoint' }

    return { ...base, state: 'running' as ProxyRunState, urls, ...identity, lastError: this.lastError }
  }

  // --------------------------------------------------------------------- config

  /** Backoff for a failing `sync()` re-apply; see the retry notes there. */
  private nextSyncAttemptAt = 0
  private syncFailures = 0
  private lastSyncError: string | null = null
  /** The sync pass in flight; a second caller joins it rather than counting its failure twice. */
  private syncing: Promise<void> | null = null
  private engineFacts: EngineFacts | null = null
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
      this.forgetCertificates(route.host)
      await this.applyNow({ force: true })
      return
    }

    // Every route on this hostname leaves: the certificate belongs to the name. Refuse when the staged
    // config would serve nothing, since a `load` the engine accepts would take the site dark.
    const hostKey = routeHostKey(route.host)
    const staged = this.render(new Set(this.config.routes.filter(entry => routeHostKey(entry.host) === hostKey).map(entry => entry.id)))
    if (boundPorts(staged).length === 0) {
      throw new DetailedError(
        `making the engine forget its certificate for "${route.host}" would leave nothing served — add another working route first`,
        { statusCode: 409, code: 'PROXY_CERT_RETRY_LAST_ROUTE' },
      )
    }
    const servedText = fs.existsSync(this.options.configPath) ? fs.readFileSync(this.options.configPath, 'utf8') : null
    await this.postConfiguration(staged)
    this.forgetCertificates(route.host)
    try {
      await this.applyNow({ force: true })
    }
    catch (error) {
      // The engine is still on the staged config, which leaves this name dark: put back what it
      // served before. Its stored pair is already gone, so the engine still asks the CA again.
      if (servedText !== null) {
        await this.postConfiguration(JSON.parse(servedText)).catch((restoreError: unknown) => {
          logger.error(`proxy:    could not restore the configuration after a failed certificate retry: ${errorMessage(restoreError)}`)
        })
      }
      throw error
    }
  }

  /** Removes the engine's stored certificates for one name, and nothing else. */
  private forgetCertificates(name: string): void {
    // Caddy's storage keys are lower-case, whatever case the route was typed in.
    const host = routeHostKey(name)
    const root = path.join(this.options.engineDir, 'data', 'certificates')
    let issuers: string[]
    try {
      issuers = fs.readdirSync(root)
    }
    catch {
      // Nothing stored yet: the next attempt is already a fresh one.
      return
    }
    for (const issuer of issuers) {
      const dir = path.join(root, issuer, host)
      // A second belt: the host comes from the route table, not a request.
      if (!dir.startsWith(`${root}${path.sep}`))
        continue
      fs.rmSync(dir, { recursive: true, force: true })
    }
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
  apply(options: { force?: boolean } = {}): Promise<void> {
    return this.exclusive(() => this.applyNow(options))
  }

  private async applyNow(options: { force?: boolean } = {}): Promise<void> {
    if (!this.config.enabled || !this.installed())
      return
    // Resolve first: publishing a route on a guess about where it dials is what the exposure rule prevents.
    await primeUpstreamResolutions(this.config)
    // Same preflight as `start()`, so DNS-01 on an older engine gets a reason, not Caddy's module error.
    await this.assertDns01Module()
    if (this.admin === null) {
      const stillThere = this.readAdmin()
      if (stillThere === null)
        return
      this.admin = stillThere
    }

    const signature = this.syncSignature()
    // While the exposure rule blocks, routes serving the panel wait; every other route keeps serving.
    const blocked = this.options.exposureBlocked()
    const rendered = this.render(blocked === null ? undefined : this.panelServingRouteIds())
    const text = `${JSON.stringify(rendered, null, 2)}\n`
    if (options.force !== true && fs.existsSync(this.options.configPath) && fs.readFileSync(this.options.configPath, 'utf8') === text) {
      this.certificateSignature = signature
      this.lastError = blocked
      return
    }

    // Ask first, so a port a stranger holds names the pid to stop.
    await this.assertPortsFree(this.config.httpPort, this.config.httpsPort)

    await this.postConfiguration(rendered, options.force === true)

    // Only now is this the configuration: the boot file never holds a revision the engine refused.
    this.rememberConfig(text)
    this.recordApplied(rendered)
    this.certificateSignature = signature
    // The reload made the engine forget unrouted names, so their stored pairs are safe to drop.
    const swept = this.sweepUnroutedCertificates()
    if (swept > 0)
      logger.info(`proxy:    dropped ${swept} certificate(s) for names no longer routed`)
    this.lastError = blocked
    if (blocked !== null)
      logger.error(`proxy:    not serving the panel's own routes — ${blocked}`)
    this.options.onStateChange()
  }

  /** Every route that would hand the engine the panel itself: `target: "panel"`, or an upstream on its listener. */
  private panelServingRouteIds(): Set<string> {
    const ports = [this.options.control().port, this.options.settings.control.port]
    return new Set(this.config.routes
      .filter(route => route.target === 'panel' || (route.target === 'external' && dialsPanel(route.url, ports)))
      .map(route => route.id))
  }

  /**
   * Certificates the engine holds for names it no longer serves, so a re-added route asks the CA again.
   * A disabled route keeps its pair.
   */
  private sweepUnroutedCertificates(): number {
    const managed = new Set(this.config.routes.filter(route => route.tls !== 'off').map(route => routeHostKey(route.host)))
    // The bare-IP fallback name is not a route, but the engine manages its certificate.
    managed.add(FALLBACK_NAME.toLowerCase())

    const root = path.join(this.options.engineDir, 'data', 'certificates')
    let issuers: string[]
    try {
      issuers = fs.readdirSync(root)
    }
    catch {
      return 0
    }

    let removed = 0
    for (const issuer of issuers) {
      const dir = path.join(root, issuer)
      let hosts: fs.Dirent[]
      try {
        hosts = fs.readdirSync(dir, { withFileTypes: true })
      }
      catch {
        continue
      }
      for (const host of hosts) {
        if (!host.isDirectory() || managed.has(host.name.toLowerCase()))
          continue
        fs.rmSync(path.join(dir, host.name), { recursive: true, force: true })
        removed += 1
      }
    }
    return removed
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
  private rememberConfig(text: string): void {
    // 0600: the generated configuration carries the DNS-01 challenge password in
    // cleartext, because the engine has to read it. The engine runs as this user.
    if (fs.existsSync(this.options.configPath))
      writeFileAtomic(this.options.previousConfigPath, fs.readFileSync(this.options.configPath, 'utf8'), { mode: 0o600 })
    writeFileAtomic(this.options.configPath, text, { mode: 0o600 })
  }

  /** The ports the engine last bound — `null` for a configured port the document did not bind. */
  private readApplied(): { httpPort: number | null, httpsPort: number | null } | null {
    try {
      const parsed = appliedRecordSchema(JSON.parse(fs.readFileSync(path.join(this.options.stateDir, 'applied.json'), 'utf8')))
      return parsed instanceof type.errors ? null : { httpPort: parsed.httpPort ?? null, httpsPort: parsed.httpsPort ?? null }
    }
    catch {
      return null
    }
  }

  /**
   * Records the ports the document actually binds; a configured port it does not bind is `null`. The
   * port preflight trusts this record, so a wrong number admits a stranger.
   */
  private recordApplied(rendered: Record<string, unknown>): void {
    const bound = boundPorts(rendered)
    const config = this.config
    this.rememberApplied(
      bound.includes(config.httpPort) ? config.httpPort : null,
      bound.includes(config.httpsPort) ? config.httpsPort : null,
    )
  }

  private rememberApplied(httpPort: number | null, httpsPort: number | null): void {
    this.forgetEngineFacts()
    writeFileAtomic(path.join(this.options.stateDir, 'applied.json'), `${JSON.stringify({ httpPort, httpsPort, at: Date.now() })}\n`, { mode: 0o600 })
  }

  /** Everything `render()` reads that moves without a config save: certificate state and live upstreams. */
  private syncSignature(): string {
    // The exposure verdict is part of it: a password that goes away (a restore of the secrets) must
    // take the panel's routes off a running engine without waiting for a route change.
    return this.resolveRoutes()
      .map(({ route, status, upstream, upstreamTls, skipVerify }) => `${route.id}:${this.certificateFor(route).state}:${status}:${upstream ?? ''}:${upstreamTls}:${skipVerify === true}`)
      .concat(this.options.exposureBlocked() === null ? [] : ['exposure-blocked'])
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
    if (!this.config.enabled || !this.installed())
      return
    // Refresh on the background tick. Status rendering itself never opens a connection.
    const state = this.facts().state
    if (state?.proof && !state.lastExit && (this.verified?.key !== state.proof.key || Date.now() - this.verified.at >= 15_000)) {
      if (!await this.live().catch(() => false))
        return
    }
    if (this.status().state !== 'running')
      return
    // Resolve first: the signature embeds the exposure verdict.
    await primeUpstreamResolutions(this.config)
    // `null`: no apply has succeeded in this process, which is a reason to apply, not a baseline to adopt.
    const signature = this.syncSignature()
    if (signature === this.certificateSignature)
      return
    // Back off: the tick is one second, and a stuck failure would otherwise post every tick.
    if (Date.now() < this.nextSyncAttemptAt)
      return
    try {
      await this.apply()
      this.certificateSignature = signature
      this.syncFailures = 0
      this.nextSyncAttemptAt = 0
    }
    catch (error) {
      const message = errorMessage(error)
      this.syncFailures += 1
      this.nextSyncAttemptAt = Date.now() + Math.min(SYNC_RETRY_MAX_MS, SYNC_RETRY_BASE_MS * 2 ** (this.syncFailures - 1))
      // Logged when the message changes, so a stuck route neither floods the log nor goes quiet.
      if (message !== this.lastSyncError) {
        this.lastSyncError = message
        logger.warn(`proxy:    could not re-apply after a certificate or upstream change: ${message}`)
      }
      if (this.lastError !== message)
        this.recordError(message)
      // Past the cap, stop retrying until the signature changes.
      if (this.syncFailures >= SYNC_MAX_FAILURES)
        this.certificateSignature = signature
    }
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

    // The gates `apply()` passes: a stored revision may serve a panel route the exposure rule now
    // refuses, or bind a port a stranger took since.
    const blocked = this.options.exposureBlocked()
    if (blocked !== null)
      throw new DetailedError(blocked, { statusCode: 400, code: 'PROXY_EXPOSURE_BLOCKED' })
    const admin = this.admin ?? this.readAdmin()
    if (admin === null)
      throw new DetailedError('the proxy engine is not running', { statusCode: 400, code: 'ENGINE_NOT_RUNNING' })
    this.admin = admin
    // The admin block is the current one, not the stored one: on Windows the admin port is chosen
    // per start, and a revision from an earlier run would move the engine off the port the panel uses.
    const restored = { ...(JSON.parse(previous) as Record<string, unknown>), admin: adminBlock(admin) }
    await this.assertPortsFree(...boundPorts(restored))

    await this.postConfiguration(restored)

    // 0600: the configuration carries the DNS-01 challenge password.
    writeFileAtomic(this.options.configPath, `${JSON.stringify(restored, null, 2)}\n`, { mode: 0o600 })
    // The record follows the engine: stale ports would refuse our own engine and admit a stranger.
    this.recordApplied(restored)
    if (current === null)
      fs.rmSync(this.options.previousConfigPath, { force: true })
    else writeFileAtomic(this.options.previousConfigPath, current, { mode: 0o600 })
    this.lastError = null
    this.options.onStateChange()
  }

  /**
   * The engine configuration for the route table. A route that cannot be built is left out (its view
   * says why), so one broken route never takes every other hostname dark.
   */
  private render(exclude?: ReadonlySet<string>): Record<string, unknown> {
    const routes = this.engineRoutes(exclude)
    return renderCaddyConfig({
      config: this.config,
      admin: this.admin ?? this.unixAdmin(),
      engineDir: this.options.engineDir,
      manual: this.manualPairs(),
      acme: this.acmeAccount(routes),
      dns01: this.dns01Input(routes),
      routes,
    })
  }

  /**
   * The uploaded pairs, tagged with a content fingerprint: the engine loads them by path, so a pair
   * replaced in place must still change the configuration.
   */
  private manualPairs(): Array<{ certificate: string, key: string, tags: string[] }> {
    if (!this.config.routes.some(route => route.tls === 'manual'))
      return []
    return this.certificateViews()
      .filter(entry => entry.present && entry.error === null)
      .map(entry => this.certificates.pairStore(entry.id))
      .flatMap((store) => {
        const pair = store.load()
        if (pair === null)
          return []
        const fingerprint = createHash('sha256').update(pair.cert).update('\0').update(pair.key).digest('hex')
        return [{ certificate: store.certPath, key: store.keyPath, tags: [`hh-sha256-${fingerprint}`] }]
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
    return this.resolveRoutes(undefined, candidate.routes)
      .filter(view => view.status === 'error' && before.get(view.route.id) !== JSON.stringify(view.route))
      .map(view => view.message ?? `"${view.route.id}" cannot be routed`)
  }

  private resolveRoutes(exclude?: ReadonlySet<string>, table: readonly ProxyRoute[] = this.config.routes): ResolvedRoute[] {
    const seen = new Map<string, string>()
    return table.filter(route => exclude?.has(route.id) !== true).map((route): ResolvedRoute => {
      // `/app`, `/app/` and `/App` render overlapping matchers, so they are the same route here.
      const key = routeKey(route)
      const clash = seen.get(key)
      if (clash !== undefined)
        return { route, status: 'error', upstream: null, upstreamTls: false, message: `"${route.host}" is routed twice (${clash} and ${route.id})` }
      seen.set(key, route.id)

      if (!route.enabled)
        return { route, status: 'disabled', upstream: null, upstreamTls: false, message: null }

      // `manual` means the uploaded pair and nothing else: without one the engine
      // would quietly obtain its own certificate for a name the user marked manual.
      if (route.tls === 'manual' && this.certificates.bestCover(route.host) === null) {
        const reason = this.certificateFor(route).message ?? `no uploaded certificate covers ${route.host}`
        return { route, status: 'error', upstream: null, upstreamTls: false, message: `"${route.id}" ${reason}` }
      }

      if (route.target === 'external') {
        const parsed = upstreamTarget(route.url)
        if (parsed === null)
          return { route, status: 'error', upstream: null, upstreamTls: false, message: `"${route.id}" needs an upstream like http://10.0.0.5:8080` }
        return { route, status: 'ok', upstream: parsed.dial, upstreamTls: parsed.tls, skipVerify: route.upstreamSkipVerify, message: null }
      }

      if (route.target === 'panel') {
        const endpoint = this.options.control()
        if (!endpoint.port)
          return { route, status: 'no-upstream', upstream: null, upstreamTls: false, message: 'the control panel is not listening' }
        return { route, status: 'ok', upstream: `${dialHost(endpoint.bindHost)}:${endpoint.port}`, upstreamTls: endpoint.protocol === 'https', skipVerify: true, message: null }
      }

      if (route.workspace.length === 0 || route.server.length === 0)
        return { route, status: 'error', upstream: null, upstreamTls: false, message: `"${route.id}" needs a workspace and a server` }

      const resolved = this.options.resolveServer(route.workspace, route.server)
      if (resolved === null)
        return { route, status: 'error', upstream: null, upstreamTls: false, message: `"${route.id}" points at ${route.workspace}/${route.server}, which does not exist` }
      if (resolved.url === null)
        return { route, status: 'no-upstream', upstream: null, upstreamTls: false, message: resolved.message ?? `${route.workspace}/${route.server} is not running` }
      return { route, status: 'ok', upstream: resolved.url.replace(/^https?:\/\//, ''), upstreamTls: resolved.url.startsWith('https://'), skipVerify: route.upstreamSkipVerify, message: null }
    })
  }

  private engineRoutes(exclude?: ReadonlySet<string>): ProxyUpstreamRoute[] {
    return this.resolveRoutes(exclude)
      .filter(resolved => resolved.status === 'ok' && resolved.upstream !== null)
      .map((resolved) => {
        const certificate = this.certificateFor(resolved.route)
        return {
          host: routeHostKey(resolved.route.host),
          path: canonicalRoutePath(resolved.route.path),
          dial: resolved.upstream!,
          upstreamTls: resolved.upstreamTls,
          upstreamSkipVerify: resolved.skipVerify === true,
          tls: resolved.route.tls,
          // A name whose certificate is not there yet gets a rendered page on the
          // cleartext side instead of a redirect into a handshake that cannot finish.
          certificateReady: certificate.state === 'issued' || certificate.state === 'local' || certificate.state === 'uploaded',
        }
      })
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
    try {
      return fs.statSync(this.enginePath).isFile()
    }
    catch {
      return false
    }
  }

  private readEngineRecord(): EngineRecord | null {
    try {
      const parsed: unknown = JSON.parse(fs.readFileSync(path.join(this.options.binDir, 'engine.json'), 'utf8'))
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))
        return null
      const parsedRecord = engineRecordSchema(parsed)
      return parsedRecord instanceof type.errors ? null : parsedRecord
    }
    catch {
      return null
    }
  }

  engineStatus(): ProxyEngineStatus {
    const path_ = this.enginePath
    const base: ProxyEngineStatus = {
      id: this.config.engine,
      installed: false,
      version: null,
      source: null,
      path: null,
      bytes: null,
      error: null,
    }
    const { binary, record } = this.facts()
    if (binary === null)
      return base
    return {
      ...base,
      installed: binary.isFile,
      version: record?.version ?? null,
      source: record?.source ?? (binary.isFile ? 'custom' : null),
      path: path_,
      bytes: record?.bytes ?? binary.size,
    }
  }

  /** Read on their own clock, never per frame; `adminPath` re-reads when the admin socket moved. */
  private facts(adminPath: string | null = null): EngineFacts {
    const cached = this.engineFacts
    if (cached !== null && Date.now() - cached.at < ENGINE_FACTS_TTL_MS && (adminPath === null || cached.adminPath === adminPath))
      return cached
    let binary: EngineFacts['binary'] = null
    try {
      const stats = fs.statSync(this.enginePath)
      binary = { isFile: stats.isFile(), size: stats.size }
    }
    catch {}
    const state = readNannyState(nannyStatePath(this.options.stateDir, PROXY_ID))
    const socket = adminPath ?? (this.admin?.kind === 'unix' ? this.admin.path : null)
    this.engineFacts = {
      at: Date.now(),
      installed: this.installed(),
      binary,
      record: binary === null ? null : this.readEngineRecord(),
      applied: this.readApplied(),
      state,
      nannyAlive: state !== null && state.nannyPid > 0 && isProcessAlive(state.nannyPid),
      adminPath: socket,
      adminPresent: socket !== null && fs.existsSync(socket),
    }
    return this.engineFacts
  }

  /** Drops the engine facts, so the next frame reads what a lifecycle step just changed. */
  forgetEngineFacts(): void {
    this.engineFacts = null
  }

  /**
   * Downloads a release from the engine's build service; an empty `version` asks for the current one.
   * Refused while the engine runs: Windows will not replace a running executable.
   */
  async install(version = ''): Promise<ProxyEngineStatus> {
    const engine = this.engine
    if (version.length > 0 && !/^v?\d+\.\d+\.\d[\w.+-]*$/.test(version)) {
      throw new DetailedError(`"${version}" is not a ${engine.info.label} version`, { statusCode: 400, code: 'INVALID_ENGINE_VERSION' })
    }
    if (this.engineRunning()) {
      throw new DetailedError(`the ${engine.info.label} engine is still running — stop it before installing another build`, { statusCode: 409, code: 'ENGINE_BUSY' })
    }
    const download = engine.download({ platform: process.platform, arch: process.arch, version })
    if (download === null) {
      throw new DetailedError(`${engine.info.label} has no build for ${process.platform}/${process.arch}`, { statusCode: 400, code: 'UNSUPPORTED_PLATFORM' })
    }

    ensureStateDir(this.options.binDir, 0o700)
    // Keeps the binary's own extension, because it is run before the swap and Windows starts a `.exe`.
    const target = path.join(path.dirname(this.enginePath), `download-${path.basename(this.enginePath)}`)
    fs.rmSync(target, { force: true })

    const response = await fetch(download.url, { redirect: 'follow', signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) })
    if (!response.ok || response.body === null) {
      throw new DetailedError(`the ${engine.info.label} build service answered ${response.status}`, { statusCode: 502, code: 'ENGINE_DOWNLOAD_FAILED' })
    }
    // The binary is executed, so where it finally came from matters: a redirect may not leave https
    // or the build service's own host.
    if (!trustedDownload(response.url, download.url)) {
      throw new DetailedError(
        `the ${engine.info.label} download was redirected to ${response.url || 'an unknown address'}, which is not the build service over https — nothing was installed`,
        { statusCode: 502, code: 'ENGINE_DOWNLOAD_UNTRUSTED' },
      )
    }

    const handle = fs.openSync(target, 'w', 0o755)
    const hash = createHash('sha256')
    let bytes = 0
    try {
      for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        bytes += buffer.length
        hash.update(buffer)
        fs.writeSync(handle, buffer)
      }
    }
    catch (error) {
      // A download cut off halfway leaves nothing behind.
      fs.closeSync(handle)
      fs.rmSync(target, { force: true })
      throw new DetailedError(`the ${engine.info.label} download failed: ${errorMessage(error)}`, { statusCode: 502, code: 'ENGINE_DOWNLOAD_FAILED' })
    }
    fs.closeSync(handle)
    if (bytes === 0) {
      fs.rmSync(target, { force: true })
      throw new DetailedError(`the ${engine.info.label} build service returned an empty binary`, { statusCode: 502, code: 'ENGINE_DOWNLOAD_FAILED' })
    }

    if (process.platform !== 'win32')
      fs.chmodSync(target, 0o755)

    // Probed before the swap. The version is what the binary reports: the build service answers an
    // unknown version with its current release.
    const probed = await this.probeEngineVersion(target)
    if (probed === null) {
      fs.rmSync(target, { force: true })
      throw new DetailedError(`the downloaded ${engine.info.label} build did not report a version, so the installed engine was kept`, { statusCode: 502, code: 'ENGINE_DOWNLOAD_FAILED' })
    }
    fs.renameSync(target, this.enginePath)

    const record: EngineRecord = {
      engine: engine.info.id,
      version: probed,
      source: 'downloaded',
      url: download.url,
      bytes,
      installedAt: Date.now(),
      digest: `sha256:${hash.digest('hex')}`,
    }
    writeFileAtomic(path.join(this.options.binDir, 'engine.json'), `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 })
    this.moduleCache = null
    this.forgetEngineFacts()
    logger.info(`proxy:    installed ${engine.info.label} ${record.version} (${Math.round(bytes / 1024 / 1024)} MB)`)
    this.options.onStateChange()
    return this.engineStatus()
  }

  /** Runs the binary for its stdout with a deadline: an operator-supplied binary that never exits must not hang `start()`. */
  private runEngine(args: string[], timeoutMs: number, binary = this.enginePath): Promise<string | null> {
    if (binary === this.enginePath && !this.installed())
      return Promise.resolve(null)
    return new Promise<string | null>((resolve) => {
      const child = spawn(binary, args, { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })
      let output = ''
      let settled = false
      let timer: NodeJS.Timeout | undefined
      let killTimer: NodeJS.Timeout | undefined
      /** The escalation is cancelled by a real exit, never by `finish`. */
      const stopEscalation = (): void => {
        if (killTimer === undefined)
          return
        clearTimeout(killTimer)
        killTimer = undefined
      }
      const finish = (value: string | null): void => {
        if (settled)
          return
        settled = true
        if (timer !== undefined)
          clearTimeout(timer)
        resolve(value)
      }
      timer = setTimeout(() => {
        // SIGTERM, then SIGKILL; the escalation outlives `finish` on purpose.
        child.kill()
        killTimer = setTimeout(() => child.kill('SIGKILL'), 500)
        killTimer.unref()
        finish(null)
      }, timeoutMs)
      child.stdout?.on('data', (chunk: Buffer) => {
        output += chunk.toString('utf8')
      })
      child.on('error', () => {
        stopEscalation()
        finish(null)
      })
      child.on('exit', () => {
        stopEscalation()
        finish(output)
      })
    })
  }

  /** Runs `version` once and reports what the binary — the installed one unless named — actually is. */
  async probeEngineVersion(binary = this.enginePath): Promise<string | null> {
    const output = await this.runEngine(['version'], this.options.engineCommandTimeoutMs ?? ENGINE_COMMAND_TIMEOUT_MS, binary)
    return output === null ? null : this.engine.parseVersion(output)
  }

  /** The modules the installed binary carries; an older build lacks ACMEProxy and fails inside the engine. */
  async installedModules(): Promise<Set<string> | null> {
    if (!this.installed())
      return null
    if (this.moduleCache !== null)
      return this.moduleCache
    const output = await this.runEngine(['list-modules'], this.options.engineCommandTimeoutMs ?? ENGINE_COMMAND_TIMEOUT_MS)
    // No answer is not an empty answer: nothing is cached, so a later call retries.
    if (output === null)
      return null
    const modules = new Set(output.split('\n').map(line => line.trim()).filter(line => line.length > 0))
    this.moduleCache = modules
    return modules
  }

  /** Refuses a downloaded binary that changed since. Checked per start, never per frame: hashing is costly. */
  private async assertEngineIntegrity(): Promise<void> {
    const record = this.readEngineRecord()
    if (record === null || record.source !== 'downloaded' || record.digest === undefined)
      return
    const actual = await fileDigest(this.enginePath)
    if (actual === record.digest)
      return
    throw new DetailedError(
      `the installed ${this.engine.info.label} binary is not the one the panel downloaded — install the engine again, or delete ${path.join(this.options.binDir, 'engine.json')} to run it as a custom build`,
      { statusCode: 409, code: 'ENGINE_INTEGRITY' },
    )
  }

  private async assertDns01Module(): Promise<void> {
    if (!this.config.dns01.enabled)
      return
    const modules = await this.installedModules()
    // An unreadable list is not evidence: the engine still gets its chance.
    if (modules === null || modules.has(DNS01_MODULE))
      return
    throw new DetailedError(
      `the installed ${this.engine.info.label} build has no ${DNS01_MODULE} module — update the engine to enable DNS-01`,
      { statusCode: 400, code: 'ENGINE_MODULE_NOT_INSTALLED' },
    )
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
    const blocked = this.options.exposureBlocked()
    if (blocked !== null)
      throw new DetailedError(blocked, { statusCode: 400, code: 'PROXY_EXPOSURE_BLOCKED' })
    if (!this.installed()) {
      throw new DetailedError('the proxy engine is not installed yet', { statusCode: 400, code: 'ENGINE_MISSING' })
    }
    await this.assertDns01Module()
    if (await this.live()) {
      const admin = this.readAdmin()
      if (admin === null) {
        throw new DetailedError('the engine is already running but its admin endpoint is unknown — stop it first', { statusCode: 409, code: 'ENGINE_ALREADY_RUNNING' })
      }
      this.admin = admin
      await this.applyNow()
      return
    }

    await this.assertEngineIntegrity()
    await this.assertPortsFree(config.httpPort, config.httpsPort)

    const admin = await (this.options.chooseAdmin ?? this.chooseAdmin.bind(this))()
    this.admin = admin
    const signature = this.syncSignature()
    const rendered = this.render()
    ensureStateDir(this.options.engineDir, 0o700)
    // The engine boots from this file; `previous.json` advances only once it is accepted, and a failed
    // start puts back what was there.
    const text = `${JSON.stringify(rendered, null, 2)}\n`
    const servedBefore = fs.existsSync(this.options.configPath) ? fs.readFileSync(this.options.configPath, 'utf8') : null
    writeFileAtomic(this.options.configPath, text, { mode: 0o600 })
    writeFileAtomic(this.options.adminPath, `${JSON.stringify(admin)}\n`, { mode: 0o600 })

    const specPath = nannySpecPath(this.options.stateDir, PROXY_ID)
    const statePath = nannyStatePath(this.options.stateDir, PROXY_ID)
    const env = {
      ...this.engine.env({ configPath: this.options.configPath, engineDir: this.options.engineDir, admin }),
      HHOSTED_SERVER_ID: PROXY_ID,
    }
    const handoff = writeNannySpec(specPath, {
      serverId: PROXY_ID,
      command: this.enginePath,
      args: this.engine.runArgs({ configPath: this.options.configPath, engineDir: this.options.engineDir, admin }),
      cwd: this.options.engineDir,
      env,
      logDir: this.options.logDir,
      logs: { persist: true, maxBytes: 2_000_000, keep: 3 },
      // Caddy shuts down gracefully on SIGTERM; the group is not ours to signal.
      stop: { signal: 'SIGTERM', killGroup: false, graceMs: 10_000, killPortHolders: false },
    })

    const launch = nannyLaunch(nannyEntryPoint(), PROXY_ID, specPath, statePath)
    const nanny = spawn(launch.command, launch.args, {
      cwd: this.options.engineDir,
      env: { ...process.env, ...env, HHOSTED_HOME: dataRoot, HHOSTED_PROJECT: projectDir, ...handoff },
      stdio: ['ignore', 'ignore', 'ignore'],
      detached: true,
      windowsHide: true,
    })
    // A failure from an earlier attempt must not be read as this one's cause.
    this.nannyError = null
    this.nanny = nanny
    // A spawn that never happens emits 'error' and no 'exit'; an unhandled 'error' ends the panel.
    const nannyGone = (): void => {
      if (this.nanny !== nanny)
        return
      this.nanny = null
      // A stale admin.json would have the next apply() reach for a dead socket.
      this.admin = null
      fs.rmSync(this.options.adminPath, { force: true })
      this.forgetEngineFacts()
      this.options.onStateChange()
    }
    nanny.on('error', (error: Error) => {
      this.nannyError = `the proxy engine's nanny could not be started: ${error.message}`
      logger.error(`proxy:    ${this.nannyError}`)
      nannyGone()
    })
    nanny.on('exit', nannyGone)

    const ready = await this.waitReady()
    if (!ready) {
      // The specific cause wins: a nanny that never spawned already recorded why.
      const failure = this.nannyError ?? `the engine did not answer on its admin endpoint within ${Math.round(READY_TIMEOUT_MS / 1000)}s: ${this.logTail()}`
      await this.stopNow().catch(() => undefined)
      if (servedBefore === null)
        fs.rmSync(this.options.configPath, { force: true })
      else
        writeFileAtomic(this.options.configPath, servedBefore, { mode: 0o600 })
      this.lastError = failure
      throw new DetailedError(failure, { statusCode: 502, code: 'ENGINE_NOT_READY' })
    }
    if (this.engineState()?.proof)
      await this.live()
    if (servedBefore !== null && servedBefore !== text)
      writeFileAtomic(this.options.previousConfigPath, servedBefore, { mode: 0o600 })
    this.recordApplied(rendered)
    this.certificateSignature = signature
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
    const statePath = nannyStatePath(this.options.stateDir, PROXY_ID)
    const state = readNannyState(statePath)

    if (state !== null && state.serverId === PROXY_ID) {
      // A state file is not proof: pids are recycled and `PROXY_ID` is constant. A live nanny vouches for
      // its `childPid`; an orphaned child is ours only when it carries the nanny's marker.
      const status = await inspectNanny(state, PROXY_ID, { statePath: nannyStatePath(this.options.stateDir, PROXY_ID) })
      const nanny = status === 'live'
      if (status === 'unknown' && usesNannyProof(state))
        throw new DetailedError('Cannot verify the proxy nanny. No signal was sent.', { statusCode: 409, code: 'ENGINE_BUSY' })
      const child = status !== 'gone' && state.childPid !== null && state.childPid > 0
        && await processCarriesServerId(state.childPid, PROXY_ID)
      if (status === 'orphan' && !child)
        throw new DetailedError('The proxy engine may still be running without its nanny. Its record was kept.', { statusCode: 409, code: 'ENGINE_BUSY' })
      const pids = [
        ...(nanny ? [state.nannyPid] : []),
        ...(nanny || child ? [state.childPid] : []),
      ].filter((pid): pid is number => pid !== null && pid > 0)

      // SIGTERM, the grace period, then SIGKILL for whatever is left: one left holding :80/:443 after the
      // records are gone could never be stopped.
      const { forced } = await terminatePids(pids, { graceMs: this.options.stopGraceMs ?? 10_000 })
      const survivors = forced.filter(isProcessAlive)
      // A process that outlived SIGKILL keeps its state file: the only record that can find it.
      if (survivors.length > 0)
        logger.warn(`proxy:    pid ${survivors.join(', ')} ignored SIGKILL — keeping ${path.basename(statePath)} so a later boot can still stop it`)
      else
        fs.rmSync(statePath, { force: true })
    }

    this.nanny = null
    this.verified = null
    this.admin = null
    this.certificates.invalidate()
    this.certificateSignature = null
    // The failure described the run that just ended.
    this.lastError = null
    fs.rmSync(nannySpecPath(this.options.stateDir, PROXY_ID), { force: true })
    fs.rmSync(this.options.adminPath, { force: true })
    fs.rmSync(path.join(this.options.stateDir, 'applied.json'), { force: true })
    this.forgetEngineFacts()
    this.options.onStateChange()
  }

  /** The panel never owns the engine's lifetime, so a shutdown leaves it serving. */
  dispose(): void {
    if (this.nanny !== null)
      this.nanny.unref()
    this.nanny = null
  }

  /**
   * May the engine bind these ports? A capped engine is non-dumpable, so `listPortHolders` cannot see
   * it: an unattributable holder is ours only when the engine is live and its applied record binds that
   * port. An attributable pid that is not the engine is always foreign.
   */
  private async assertPortsFree(...ports: number[]): Promise<void> {
    const state = readNannyState(nannyStatePath(this.options.stateDir, PROXY_ID))
    const live = state !== null && await nannyIsAlive(state, PROXY_ID, { statePath: nannyStatePath(this.options.stateDir, PROXY_ID) })
    // The applied record, not `engineRoutes()`: a stopped upstream would empty that set.
    const applied = this.readApplied()
    const binds = new Set([applied?.httpPort ?? null, applied?.httpsPort ?? null].filter((port): port is number => port !== null))
    const enginePids = state === null ? [] : [state.nannyPid, state.childPid].filter((pid): pid is number => pid !== null)

    for (const port of ports) {
      if (await isPortFree(port))
        continue
      const holders = await listPortHolders(port)
      if (holders.some(pid => enginePids.includes(pid)))
        continue
      // A pid we can attribute is decisive: the engine is the only listener that may be ours.
      if (holders.length > 0) {
        throw new DetailedError(
          `port ${port} is already in use${this.describeHolders(port, holders)} — stop what holds it, or set another port in the reverse proxy settings`,
          { statusCode: 409, code: 'PROXY_PORT_IN_USE', detail: { port, holders } },
        )
      }
      // Unattributable: ours only if the engine is live *and* this configuration binds the port.
      if (live && binds.has(port))
        continue
      throw new DetailedError(
        `port ${port} is already in use${this.describeHolders(port, holders)} — stop what holds it, or set another port in the reverse proxy settings`,
        { statusCode: 409, code: 'PROXY_PORT_IN_USE', detail: { port, holders } },
      )
    }
  }

  /** Who holds a busy port. An empty holder list means uninspectable (a capped engine, a docker proxy), never idle. */
  private describeHolders(port: number, holders: number[]): string {
    if (holders.length > 0)
      return ` (pid ${holders.join(', ')})`
    const state = readNannyState(nannyStatePath(this.options.stateDir, PROXY_ID))
    // The engine's own ports were accepted earlier, so this is not the engine.
    if (state !== null) {
      const applied = this.readApplied()
      const bound = [applied?.httpPort ?? null, applied?.httpsPort ?? null].filter((port): port is number => port !== null)
      return bound.length === 0
        ? ' — the listener cannot be identified by this user (a process carrying cap_net_bind_service is non-dumpable), and the engine has no applied ports to match it against'
        : ` — the listener cannot be identified by this user (a process carrying cap_net_bind_service is non-dumpable), and the panel's engine binds :${bound.join('/')}, not this port`
    }
    return ' — the socket cannot be inspected by this user, so the holder cannot be named'
  }

  // ----------------------------------------------------------------------- admin

  private unixAdmin(): Extract<ProxyAdminTransport, { kind: 'unix' }> {
    return { kind: 'unix', path: path.join(this.options.stateDir, 'admin.sock') }
  }

  private async chooseAdmin(): Promise<ProxyAdminTransport> {
    const unix = this.unixAdmin()
    // Unix socket paths are capped (about 104 bytes on macOS).
    if (process.platform !== 'win32' && Buffer.byteLength(unix.path) <= 100) {
      // A socket file left by a killed engine would stop it binding a new one.
      fs.rmSync(unix.path, { force: true })
      return unix
    }
    // No unix sockets here, so loopback TCP plus the engine's own origin check.
    for (let attempt = 0; attempt < 20; attempt++) {
      const port = 45_000 + Math.floor(Math.random() * 10_000)
      if (await isPortFree(port))
        return { kind: 'tcp', host: '127.0.0.1', port, origin: `http://127.0.0.1:${port}` }
    }
    throw new DetailedError('could not find a free loopback port for the engine admin endpoint', { statusCode: 500, code: 'PROXY_NO_ADMIN_PORT' })
  }

  private readAdmin(): ProxyAdminTransport | null {
    try {
      const parsed = adminRecordSchema(JSON.parse(fs.readFileSync(this.options.adminPath, 'utf8')))
      if (parsed instanceof type.errors)
        return null
      if (parsed.kind === 'unix')
        return parsed.path.length > 0 ? { kind: 'unix', path: parsed.path } : null
      return parsed.port > 0 ? { kind: 'tcp', host: parsed.host, port: parsed.port, origin: parsed.origin } : null
    }
    catch {
      return null
    }
  }

  private request(method: string, urlPath: string, body?: unknown, extraHeaders: Record<string, string> = {}): Promise<{ status: number, body: string }> {
    if (this.admin === null)
      return Promise.reject(new DetailedError('the proxy engine is not running', { statusCode: 400, code: 'ENGINE_NOT_RUNNING' }))
    return adminRequest(this.admin, method, urlPath, body, extraHeaders)
  }

  private async waitReady(): Promise<boolean> {
    if (this.options.waitReady !== undefined)
      return this.options.waitReady()
    const deadline = Date.now() + READY_TIMEOUT_MS
    while (Date.now() < deadline) {
      // The nanny is gone, so nothing will answer: fail now.
      if (this.nanny === null)
        return false
      try {
        const result = await this.request('GET', '/config/')
        if (result.status < 400)
          return true
      }
      catch {
        // Not up yet, or not there at all.
      }
      await new Promise(resolve => setTimeout(resolve, READY_POLL_MS))
    }
    return false
  }

  private logTail(): string {
    try {
      const file = path.join(this.options.logDir, `${PROXY_ID}.log`)
      const text = fs.readFileSync(file, 'utf8')
      const lines = text.trimEnd().split('\n').slice(-3)
      return lines.map((line) => {
        try {
          const parsed = JSON.parse(line) as { text?: string }
          return parsed.text ?? line
        }
        catch {
          return line
        }
      }).join(' | ')
    }
    catch {
      return 'no engine output yet'
    }
  }
}

/** The final address after redirects is https on the requested host or a subdomain of it. */
function trustedDownload(finalUrl: string, requestedUrl: string): boolean {
  try {
    const final = new URL(finalUrl)
    const host = new URL(requestedUrl).hostname
    return final.protocol === 'https:' && (final.hostname === host || final.hostname.endsWith(`.${host}`))
  }
  catch {
    return false
  }
}

/** `sha256:<hex>` of a file, streamed. */
async function fileDigest(file: string): Promise<string | null> {
  const hash = createHash('sha256')
  try {
    for await (const chunk of fs.createReadStream(file))
      hash.update(chunk as Buffer)
  }
  catch {
    return null
  }
  return `sha256:${hash.digest('hex')}`
}
