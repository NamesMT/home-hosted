import type { DdnsFetch, DdnsRecord } from '#src/providers/ddns/types'
import type { NotificationService } from '#src/services/notifications'
import type { DdnsConfig, DdnsRecordState, DdnsRecordView, DdnsStatus } from '#src/shared/contracts'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { writeFileAtomic } from '#src/helpers/atomic'
import { logger } from '#src/helpers/logger'
import { ddnsProvider } from '#src/providers/ddns'
import { detectPublicAddress } from '#src/providers/ddns/ip'
import { normalizeHost } from '#src/providers/ddns/types'
import { errorMessage } from '#src/shared/error-message'
import { isRecord } from '#src/shared/shape'

/** One provider update (its lookups included), or one address detection. */
const REQUEST_TIMEOUT_MS = 30_000
/** The whole pass, only as a backstop: each request has its own deadline above. */
const RUN_TIMEOUT_MS = 10 * 60_000

interface CacheEntry {
  ip: string
  updatedAt: number
  zoneId?: string
  recordId?: string
  /** A fingerprint of the record options sent with `ip` (ttl, proxied, zone); absent in an older cache. */
  options?: string
}

interface DdnsStateFile {
  version: 1
  updatedAt: number
  /** Last address each `host|type|account|provider` was confirmed to serve, so an unchanged IP costs no call. */
  records: Record<string, CacheEntry>
}

interface ResultEntry {
  state: DdnsRecordState
  ip: string | null
  message: string | null
  updatedAt: number | null
  stopped?: boolean
}

/** A permanent refusal, and what it was given: the same inputs would get the same answer. */
interface StoppedEntry {
  fingerprint: string
  message: string
}

export interface DdnsDeps {
  getConfig: () => DdnsConfig
  /** Provider credentials for one account, or null when none are stored for that provider. */
  getCredentials: (accountId: string, provider: string) => Record<string, string> | null
  notifications: NotificationService
  statePath: string
  /** The pre-rename cache, adopted when `statePath` does not exist yet. */
  legacyStatePath?: string
  fetchImpl?: DdnsFetch
  now?: () => number
  /** Overrides for the request and pass deadlines; tests only. */
  timeouts?: { requestMs?: number, runMs?: number }
}

function emptyState(): DdnsStateFile {
  return { version: 1, updatedAt: 0, records: {} }
}

/**
 * The cache an older release left at the legacy path, moved to the new one. Only a file shaped like
 * that cache is taken: the same name is a persistent `ddns` entry's nanny state, which stays put.
 */
function adoptLegacyState(file: string, legacy: string): void {
  if (fs.existsSync(file))
    return
  try {
    const text = fs.readFileSync(legacy, 'utf8')
    const parsed = JSON.parse(text) as unknown
    if (!isRecord(parsed) || !isRecord(parsed.records))
      return
    writeFileAtomic(file, text)
    fs.rmSync(legacy, { force: true })
  }
  catch {
    // Nothing there, or nothing readable: the cache only saves provider calls.
  }
}

/** Also read by `doctor` for the addresses last confirmed, which no panel needs to be running for. */
export function readDdnsState(file: string): DdnsStateFile {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<DdnsStateFile>
    const records: Record<string, CacheEntry> = {}
    for (const [key, value] of Object.entries(parsed?.records ?? {})) {
      // A key from before the account and provider were part of it is a miss, not a match.
      if (typeof value?.ip === 'string' && key.split('|').length === 4)
        records[key] = value
    }
    return { version: 1, updatedAt: typeof parsed?.updatedAt === 'number' ? parsed.updatedAt : 0, records }
  }
  catch {
    // A missing or unreadable cache only costs one extra provider call.
    return emptyState()
  }
}

function cacheKey(host: string, type: string, account: string, provider: string): string {
  return `${normalizeHost(host)}|${type}|${account}|${provider}`
}

function fingerprint(input: unknown): string {
  return createHash('sha256').update(JSON.stringify(input)).digest('hex')
}

/**
 * Keeps a list of hostnames pointed at this machine's public address. A provider is only called when
 * the address differs from the one it last confirmed, to stay inside rate limits.
 */
export class DdnsService {
  private readonly results = new Map<string, ResultEntry>()
  private readonly stopped = new Map<string, StoppedEntry>()
  private persisted: DdnsStateFile
  private running = false
  private active: AbortController | null = null
  private pass: Promise<DdnsStatus> | null = null
  /** A forced pass asked for while another ran, started once that one ends. */
  private queuedForce: Promise<DdnsStatus> | null = null
  private disposed = false
  /** Null until the first pass, so a fresh panel looks immediately. */
  private lastStartedAt: number | null = null
  private lastRunAt: number | null = null
  private lastResult: string | null = null
  private ipv4: string | null = null
  private ipv6: string | null = null

  constructor(private readonly deps: DdnsDeps) {
    if (deps.legacyStatePath !== undefined)
      adoptLegacyState(deps.statePath, deps.legacyStatePath)
    this.persisted = readDdnsState(deps.statePath)
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now()
  }

  get view(): DdnsStatus {
    return {
      enabled: this.deps.getConfig().enabled,
      running: this.running,
      lastRunAt: this.lastRunAt,
      lastResult: this.lastResult,
      ipv4: this.ipv4,
      ipv6: this.ipv6,
      records: this.records(),
    }
  }

  private records(): DdnsRecordView[] {
    const config = this.deps.getConfig()
    const views: DdnsRecordView[] = []
    for (const domain of config.domains) {
      const account = config.accounts.find(entry => entry.id === domain.account)
      const provider = account === undefined ? null : ddnsProvider(account.provider)
      for (const type of domain.types) {
        const key = cacheKey(domain.host, type, domain.account, account?.provider ?? '')
        const found = this.results.get(key)
        views.push({
          host: domain.host,
          account: domain.account,
          provider: account?.provider ?? '',
          type,
          ip: found?.ip ?? this.persisted.records[key]?.ip ?? null,
          state: found?.state ?? (provider === null ? 'skipped' : 'pending'),
          message: found?.message ?? (account === undefined ? `unknown account "${domain.account}"` : provider === null ? `unknown provider "${account.provider}"` : null),
          updatedAt: found?.updatedAt ?? null,
          ...(found?.stopped === true ? { stopped: true } : {}),
        })
      }
    }
    return views
  }

  /**
   * Makes the next tick run immediately, after a config or credential save, and lifts every
   * permanent stop. Naming an account forgets what its records were confirmed to serve, because
   * new credentials may reach another provider account.
   */
  refresh(options: { account?: string } = {}): void {
    this.active?.abort()
    this.lastStartedAt = null
    this.stopped.clear()
    this.results.clear()
    if (options.account !== undefined) {
      let invalidated = false
      for (const key of Object.keys(this.persisted.records)) {
        if (key.split('|')[2] !== options.account)
          continue
        delete this.persisted.records[key]
        invalidated = true
      }
      // A restart before the next pass must not restore the previous account's confirmations.
      if (invalidated)
        this.writeState()
    }
  }

  /** Non-blocking: a slow provider must never hold up health probes. */
  tick(now = this.now()): void {
    if (this.disposed || this.running)
      return
    const config = this.deps.getConfig()
    if (!config.enabled)
      return
    if (this.lastStartedAt !== null && now - this.lastStartedAt < config.intervalMs)
      return
    this.lastStartedAt = now
    void this.run().catch((error: unknown) => {
      logger.error('ddns pass failed', error)
    })
  }

  /**
   * Runs one pass now; `force` re-sends addresses the cache already knows. During a pass, a plain run
   * joins it and a forced one runs right after it.
   */
  run(options: { force?: boolean } = {}): Promise<DdnsStatus> {
    if (this.disposed)
      return Promise.resolve(this.view)
    if (this.pass !== null) {
      if (options.force !== true)
        return this.pass
      const next = () => {
        this.queuedForce = null
        return this.run({ force: true })
      }
      this.queuedForce ??= this.pass.then(next, next)
      return this.queuedForce
    }
    const pass = this.runPass(options).finally(() => {
      if (this.pass === pass)
        this.pass = null
    })
    this.pass = pass
    return pass
  }

  private async runPass(options: { force?: boolean }): Promise<DdnsStatus> {
    const config = this.deps.getConfig()
    const controller = new AbortController()
    const { signal } = controller
    const runSignal = AbortSignal.timeout(this.deps.timeouts?.runMs ?? RUN_TIMEOUT_MS)
    const requestSignal = (): AbortSignal => AbortSignal.any([signal, runSignal, AbortSignal.timeout(this.deps.timeouts?.requestMs ?? REQUEST_TIMEOUT_MS)])
    const transport = this.deps.fetchImpl ?? fetch
    // A provider can look up a zone, look up a record and then write it. Check each step.
    const fetchImpl: DdnsFetch = (url, init) => {
      signal.throwIfAborted()
      return transport(url, init)
    }
    this.active = controller
    this.running = true
    let changed = 0
    let unchanged = 0
    let failed = 0
    let skipped = 0
    let stopped = 0

    try {
      const wanted = this.wantedFamilies(config)
      const [ipv4, ipv6] = await Promise.all([
        wanted.ipv4 ? detectPublicAddress('A', config.ipv4.url, fetchImpl, requestSignal()) : { ip: null, error: null },
        wanted.ipv6 ? detectPublicAddress('AAAA', config.ipv6.url, fetchImpl, requestSignal()) : { ip: null, error: null },
      ])
      signal.throwIfAborted()
      const detected = { ipv4, ipv6 }
      if (detected.ipv4.ip !== null)
        this.ipv4 = detected.ipv4.ip
      if (detected.ipv6.ip !== null)
        this.ipv6 = detected.ipv6.ip
      if (detected.ipv4.error !== null)
        logger.warn(`ddns: could not detect the public IPv4 address (${detected.ipv4.error})`)
      if (detected.ipv6.error !== null)
        logger.warn(`ddns: could not detect the public IPv6 address (${detected.ipv6.error})`)

      for (const domain of config.domains) {
        if (!domain.enabled)
          continue
        const account = config.accounts.find(entry => entry.id === domain.account)
        const provider = account === undefined ? null : ddnsProvider(account.provider)
        const credentials = account === undefined ? null : this.deps.getCredentials(account.id, account.provider)

        for (const type of domain.types) {
          const key = cacheKey(domain.host, type, domain.account, account?.provider ?? '')
          const family = type === 'A' ? 'ipv4' : 'ipv6'
          const familyConfig = type === 'A' ? config.ipv4 : config.ipv6
          const address = type === 'A' ? detected.ipv4.ip : detected.ipv6.ip

          if (provider === null || account === undefined) {
            this.remember(key, 'skipped', address, `unknown account or provider for "${domain.account}"`)
            skipped += 1
            continue
          }
          if (!familyConfig.enabled) {
            this.remember(key, 'skipped', address, `${type} records need ${family} detection, which is off`)
            skipped += 1
            continue
          }
          if (address === null) {
            this.remember(key, 'skipped', null, detected[family].error ?? `no public ${family} address was found`)
            skipped += 1
            continue
          }
          if (!provider.families.includes(type)) {
            this.remember(key, 'skipped', address, `${provider.label} cannot manage ${type} records`)
            skipped += 1
            continue
          }
          // The options travel with the address: an edited `proxied`/`ttl` must reach the provider
          // now, not whenever the address next changes.
          const ttl = domain.ttl ?? config.ttl
          const recordOptions = fingerprint({ ttl, proxied: domain.proxied, zone: domain.zone ?? null })
          const confirmed = this.persisted.records[key]
          if (!options.force && confirmed?.ip === address && confirmed.options === recordOptions) {
            this.remember(key, 'unchanged', address, null)
            unchanged += 1
            continue
          }

          const record: DdnsRecord = {
            host: domain.host,
            type,
            ip: address,
            ttl,
            proxied: domain.proxied,
            ...(domain.zone === undefined ? {} : { zone: domain.zone }),
            ...(confirmed === undefined ? {} : { cache: { ...(confirmed.zoneId === undefined ? {} : { zoneId: confirmed.zoneId }), ...(confirmed.recordId === undefined ? {} : { recordId: confirmed.recordId }) } }),
          }

          const update = provider.update
          if (update === undefined) {
            this.remember(key, 'skipped', address, `the "${account.provider}" provider does not update addresses`)
            skipped += 1
            continue
          }
          const inputs = fingerprint({ domain, account, credentials })
          const stop = this.stopped.get(key)
          if (!options.force && stop !== undefined && stop.fingerprint === inputs) {
            this.remember(key, 'error', address, `stopped: ${stop.message} — fix the hostname, account or credentials, or run a check`, true)
            stopped += 1
            continue
          }
          this.stopped.delete(key)

          const result = await update(record, { credentials: credentials ?? {}, fetch: fetchImpl, signal: requestSignal() })
          signal.throwIfAborted()
          if (result.ok) {
            this.persisted.records[key] = {
              ip: address,
              updatedAt: this.now(),
              options: recordOptions,
              ...(result.cache?.zoneId === undefined ? {} : { zoneId: result.cache.zoneId }),
              ...(result.cache?.recordId === undefined ? {} : { recordId: result.cache.recordId }),
            }
            this.remember(key, result.changed ? 'ok' : 'unchanged', address, result.message)
            if (result.changed)
              changed += 1
            else
              unchanged += 1
          }
          else {
            if (result.permanent === true)
              this.stopped.set(key, { fingerprint: inputs, message: result.error ?? result.message })
            this.remember(key, 'error', address, result.error ?? result.message, result.permanent === true)
            failed += 1
            logger.warn(`ddns: ${domain.host} ${type}: ${result.error ?? result.message}`)
          }
        }
      }
    }
    catch (error) {
      if (!signal.aborted)
        throw error
    }
    finally {
      this.active = null
      this.running = false
      if (!signal.aborted) {
        this.lastRunAt = this.now()
        this.persisted.updatedAt = this.lastRunAt
        this.writeState()
        this.lastResult = this.describe(changed, unchanged, failed, skipped, stopped)
        this.announce({ changed, failed })
      }
    }

    return this.view
  }

  private wantedFamilies(config: DdnsConfig): { ipv4: boolean, ipv6: boolean } {
    return {
      ipv4: config.ipv4.enabled && config.domains.some(domain => domain.enabled && domain.types.includes('A')),
      ipv6: config.ipv6.enabled && config.domains.some(domain => domain.enabled && domain.types.includes('AAAA')),
    }
  }

  private remember(key: string, state: DdnsRecordState, ip: string | null, message: string | null, stopped = false): void {
    this.results.set(key, { state, ip, message, updatedAt: this.now(), ...(stopped ? { stopped: true } : {}) })
  }

  private describe(changed: number, unchanged: number, failed: number, skipped: number, stopped: number): string {
    const parts = [
      changed > 0 ? `${changed} updated` : null,
      unchanged > 0 ? `${unchanged} already current` : null,
      failed > 0 ? `${failed} failed` : null,
      stopped > 0 ? `${stopped} stopped` : null,
      skipped > 0 ? `${skipped} skipped` : null,
    ].filter((part): part is string => part !== null)
    return parts.length === 0 ? 'nothing to update' : parts.join(', ')
  }

  /** One message per pass, so a flapping provider cannot flood the chat. */
  private announce(counts: { changed: number, failed: number }): void {
    if (counts.changed === 0 && counts.failed === 0)
      return
    if (counts.failed > 0) {
      this.deps.notifications.notify({
        serverId: 'ddns',
        label: 'DDNS',
        reason: 'ddns-error',
        detail: this.lastResult ?? 'a dynamic DNS update failed',
      })
      return
    }
    this.deps.notifications.notify({
      serverId: 'ddns',
      label: 'DDNS',
      reason: 'ddns',
      detail: this.lastResult ?? 'a dynamic DNS record changed',
    })
  }

  private writeState(): void {
    try {
      writeFileAtomic(this.deps.statePath, `${JSON.stringify(this.persisted, null, 2)}\n`)
    }
    catch (error) {
      logger.warn(`ddns: could not save its state (${errorMessage(error)})`)
    }
  }

  dispose(): void {
    this.disposed = true
    this.active?.abort()
  }
}
