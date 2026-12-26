import type { AccountRecord } from '#src/config/secrets'
import type { AuditRecord } from '#src/services/audit-log'
import type { AnnounceOutcome, NotificationEvent } from '#src/services/notifications'
import type { ControlConfig, ProxyConfig } from '#src/shared/contracts'
import crypto from 'node:crypto'
import fs from 'node:fs'
import { invocation } from '#src/cli/io'
import { writeFileAtomic } from '#src/helpers/atomic'
import { logger } from '#src/helpers/logger'
import { networkOf } from '#src/helpers/network-of'
import { isOwnAddress } from '#src/middleware/loopback'
import { reasonLine } from '#src/services/standing-alerts'
import { errorMessage } from '#src/shared/error-message'
import { accessSummary } from '#src/shared/proxy-access'

const CHECK_MS = 5000
const RETRY_MS = 5 * 60_000
const RETRY_MAX_MS = 24 * 60 * 60_000
/** Keeps a message inside a chat's size limit. */
const LISTED = 10
/** Lines kept while no destination answers. */
const PENDING_MAX = 50
/** The longest a line waits for others to join it. */
const JOIN_MS = 15_000
const NETWORKS_MAX = 200
/** An account that keeps changing networks is told of ever less often, down to once a day. */
const NETWORK_PAUSE_MS = 10 * 60_000
const DAY_MS = 24 * 60 * 60_000
/** How often "nothing changed" is written, so a change made while the panel is off is not put down to an old request. */
const SAVE_MS = 10 * 60_000

/** Requests that can change what is watched, to name who asked. */
const RELATED = /^(?:cli (?:account|migrate|backup restore)|.*\/(?:auth\/(?:accounts|password)|settings|proxy|config-history|backups\/restore)(?:\/|$))/

/** What is watched, as text: `account "ops"` → `scopes` → `read, config`. Every field is always present. */
type Snapshot = Record<string, Record<string, string>>

interface AccessRecord {
  snapshot: Snapshot | null
  /** When `snapshot` was last seen to hold: whatever changed it was asked for later. Written now and then. */
  snapshotAt: number
  /** The networks each account has been used from. */
  networks: Record<string, string[]>
  /** New networks nobody has been told yet (the first two and the last), and when the next message about the account may go. */
  arrivals: Record<string, { ips: string[], count: number, notBefore: number, pause: number }>
  /** Lines nobody has been told yet: the first ones, and how many more there were. */
  pending: string[]
  dropped: number
  /** Where to look in the audit log for who asked for the changes among them. */
  pendingSince: number | null
}

export interface WatchedAccess {
  accounts: AccountRecord[]
  control: ControlConfig
  proxy: ProxyConfig
}

export interface AccessAlertsOptions {
  file: string
  announce: (event: NotificationEvent) => Promise<AnnounceOutcome>
  /** `null` while the files cannot be read: that is not a change. */
  current: () => WatchedAccess | null
  /** The newest audit entries, newest first. */
  recentChanges: () => AuditRecord[]
}

function text(value: unknown): string {
  return typeof value === 'string' ? value || 'none' : Array.isArray(value) ? value.join(', ') || 'none' : value === undefined ? 'none' : typeof value === 'object' ? JSON.stringify(value) : String(value)
}

function fields(value: object): Record<string, string> {
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, text(entry)]))
}

function fingerprint(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex').slice(0, 16)
}

function snapshotOf({ accounts, control, proxy }: WatchedAccess): Snapshot {
  const snapshot: Snapshot = {
    'panel sign-in': fields(control.auth),
    'panel address': fields({ bind: control.host, port: control.port, allowedHosts: control.allowedHosts, tls: control.tls.enabled }),
    'reverse proxy': fields({ enabled: proxy.enabled, httpPort: proxy.httpPort, httpsPort: proxy.httpsPort }),
  }
  for (const account of accounts) {
    snapshot[`account "${account.id}"`] = {
      enabled: String(account.enabled),
      scopes: text(account.scopes),
      workspaces: account.workspaces === undefined ? 'all' : text(account.workspaces),
      servers: account.servers === undefined ? 'all' : text(account.servers),
      temporary: account.temporary === undefined ? 'none' : `${account.temporary.scopes.join(', ')} until ${new Date(account.temporary.until).toISOString()}`,
      // These two only tell one value from the next.
      twoStep: account.twoStep === undefined ? 'off' : fingerprint(account.twoStep.secret),
      secret: fingerprint(account.hash),
    }
  }
  for (const { id, upstreamSkipVerify, access, ...route } of proxy.routes)
    snapshot[`proxy route "${id}"`] = fields({ ...route, upstreamSkipVerify: upstreamSkipVerify === true, access: accessSummary(access) ?? 'everyone' })
  return snapshot
}

function ended(grant: string, now: number): boolean {
  return Date.parse(grant.split(' until ')[1] ?? '') <= now
}

function added(name: string, value: Record<string, string>): string {
  if (name.startsWith('account '))
    return `${name} was created with ${value.scopes}${value.temporary === 'none' ? '' : `, and temporary ${value.temporary}`}`
  return `${name} was added: ${value.host}${value.path === 'none' ? '' : value.path} to ${value.target === 'server' ? `${value.workspace}/${value.server}` : value.target === 'external' ? value.url : value.target}`
}

function changed(name: string, before: Record<string, string>, after: Record<string, string>, now: number): string | null {
  const parts: string[] = []
  for (const [field, value] of Object.entries(after)) {
    const old = before[field]
    // A field this release added is not a change.
    if (old === undefined || old === value)
      continue
    if (field === 'secret')
      parts.push('has a new secret')
    else if (field === 'twoStep')
      parts.push(value === 'off' ? 'no longer needs a code to sign in' : old === 'off' ? 'now needs a code to sign in' : 'has a new authenticator app')
    else if (field !== 'temporary')
      parts.push(`${field}: ${old} → ${value}`)
    else if (value !== 'none')
      parts.push(`has temporary ${value}`)
    else if (!ended(old, now))
      parts.push('temporary access ended early')
  }
  return parts.length === 0 ? null : `${name} ${parts.join('; ')}`
}

/** What differs, one line each. */
function differences(before: Snapshot, after: Snapshot, now: number): string[] {
  const lines: string[] = []
  for (const [name, value] of Object.entries(after)) {
    const old = before[name]
    const line = old !== undefined ? changed(name, old, value, now) : /^(?:account|proxy route) /.test(name) ? added(name, value) : null
    if (line !== null)
      lines.push(line)
  }
  for (const name of Object.keys(before)) {
    if (after[name] === undefined)
      lines.push(`${name} was removed`)
  }
  return lines.map(reasonLine)
}

function usedFrom(id: string, { ips, count }: { ips: string[], count: number }): string {
  return `account "${id}" was used from ${count === 1 ? `${ips[0]}, a network it was not used from before` : `${count} networks it was not used from before, among them ${ips.join(', ')}`}`
}

function requestedBy({ account, client, via }: AuditRecord): string {
  const who = account ?? client
  return who === undefined ? via ?? 'unknown' : `${who} (${via})`
}

/**
 * Tells the owner when who can reach the panel, or what it exposes, changed: an account, the sign-in
 * settings, a proxy route, or an account used from a network it was never used from.
 *
 * It compares what is stored rather than listening to requests, so a change made by the CLI, by hand
 * or while the panel was off is noticed too.
 */
export class AccessAlerts {
  private readonly record: AccessRecord
  private checkedAt = 0
  private savedAt = 0
  /** Set while new lines wait one check, so changes made together share one message. */
  private settling = false
  /** When the oldest of them came. */
  private waitingSince: number | null = null
  private sending = false
  /** How many of the kept lines are being sent, and so are about to make room. */
  private inFlight = 0
  private attempts = 0
  private retryAt = 0

  constructor(private readonly options: AccessAlertsOptions) {
    this.record = this.load()
  }

  /** An account was used, by sign-in or by a bearer credential. `ip` is `null` when the request had none. */
  used(accountId: string, ip: string | null): void {
    const network = networkOf(ip)
    // An id can be `constructor`.
    const known = Object.hasOwn(this.record.networks, accountId) ? this.record.networks[accountId]! : []
    if (network === null || known.includes(network) || isOwnAddress(ip))
      return
    this.record.networks[accountId] = [...known, network].slice(-NETWORKS_MAX)
    const arrival = Object.hasOwn(this.record.arrivals, accountId) ? this.record.arrivals[accountId]! : { ips: [], count: 0, notBefore: 0, pause: 0 }
    this.record.arrivals[accountId] = { ...arrival, ips: [...arrival.ips.slice(0, 2), ip!], count: arrival.count + 1 }
    // News of another kind may find a destination that works again; more of the same waits.
    if (arrival.count === 0)
      this.retryNow()
    this.settling = true
    this.save()
  }

  /** Something else about an account that its owner should hear of. */
  note(line: string): void {
    this.add([line])
    this.save()
  }

  /** Never rejects; one pass at a time. */
  async tick(now = Date.now()): Promise<void> {
    if (this.sending || Math.abs(now - this.checkedAt) < CHECK_MS)
      return
    this.checkedAt = now
    const settled = !this.settling
    this.settling = false
    try {
      this.check(now)
    }
    catch (error) {
      logger.warn(`the access check failed: ${errorMessage(error)}`)
    }
    const arrived = Object.keys(this.record.arrivals).filter(id => this.record.arrivals[id]!.count > 0 && now >= this.record.arrivals[id]!.notBefore)
    if (this.record.pending.length + this.record.dropped + arrived.length === 0)
      return
    this.waitingSince ??= now
    if (now >= this.retryAt && ((settled && !this.settling) || now - this.waitingSince >= JOIN_MS))
      await this.send(now, arrived)
  }

  private check(now: number): void {
    const current = this.options.current()
    if (current === null)
      return
    const { snapshot: before, snapshotAt } = this.record
    const after = snapshotOf(current)
    if (before !== null && JSON.stringify(before) === JSON.stringify(after)) {
      this.record.snapshotAt = now
      if (now - this.savedAt >= SAVE_MS)
        this.save()
      return
    }
    const lines = before === null ? [] : differences(before, after, now)
    if (lines.length > 0) {
      this.record.pendingSince ??= snapshotAt
      this.add(lines)
    }
    this.record.snapshot = after
    this.record.snapshotAt = now
    const accounts = new Set(current.accounts.map(account => account.id))
    for (const id of Object.keys(this.record.networks)) {
      if (!accounts.has(id)) {
        const arrival = this.record.arrivals[id]
        if (arrival !== undefined && arrival.count > 0)
          this.add([usedFrom(id, arrival)])
        delete this.record.networks[id]
        delete this.record.arrivals[id]
      }
    }
    this.save()
  }

  private add(lines: string[]): void {
    const all = [...this.record.pending, ...lines]
    this.record.pending = all.slice(0, this.inFlight + PENDING_MAX)
    this.record.dropped += all.length - this.record.pending.length
    this.settling = true
    this.retryNow()
  }

  private retryNow(): void {
    this.attempts = 0
    this.retryAt = 0
  }

  /** Read when the message is sent: an entry is written once its request has ended, after the change. */
  private askedFor(since: number): string[] {
    const by = this.options.recentChanges()
      .filter(entry => entry.outcome !== 'refused' && Date.parse(entry.at) + (entry.durationMs ?? 0) >= since && RELATED.test(entry.action))
      .map(requestedBy)
    return by.length === 0 ? [] : [`asked for by ${[...new Set(by)].slice(0, LISTED).join(', ')}`]
  }

  private async send(now: number, arrived: string[]): Promise<void> {
    const { pending, dropped, pendingSince } = this.record
    const told = new Map(arrived.map(id => [id, this.record.arrivals[id]!]))
    const networks = [...told].map(([id, arrival]) => usedFrom(id, arrival))
    // Neither kind may push the other out of the part that is shown.
    const lines = [...networks.slice(0, 3), ...pending, ...networks.slice(3)]
    const more = dropped + Math.max(0, lines.length - LISTED)
    this.sending = true
    this.inFlight = pending.length
    let outcome: AnnounceOutcome = 'failed'
    try {
      outcome = await this.options.announce({
        serverId: 'access',
        label: 'Panel access',
        reason: 'access',
        detail: [
          ...lines.slice(0, LISTED),
          ...(more > 0 ? [`and ${more} more`] : []),
          ...(pendingSince === null ? [] : this.askedFor(pendingSince)),
          `If this was not you: Global settings → Authentication lists every change and who asked, and \`${invocation()} account revoke <id>\` closes an account.`,
        ].join('\n'),
      })
    }
    catch (error) {
      logger.warn(`notification failed: ${errorMessage(error)}`)
    }
    finally {
      this.sending = false
      this.inFlight = 0
    }
    if (outcome === 'failed') {
      this.attempts += 1
      this.retryAt = now + Math.min(RETRY_MAX_MS, RETRY_MS * 2 ** (this.attempts - 1))
      return
    }
    // Nobody wants it: dropped all the same, or a destination added later hears old news.
    this.record.pending = this.record.pending.slice(pending.length)
    this.record.dropped -= dropped
    if (this.record.pending.length === 0)
      this.record.pendingSince = null
    for (const [id, { count, notBefore, pause: before }] of told) {
      const since = this.record.arrivals[id]
      if (since === undefined)
        continue
      const pause = now - notBefore > DAY_MS ? NETWORK_PAUSE_MS : Math.min(DAY_MS, before * 2)
      this.record.arrivals[id] = { ips: since.count > count ? since.ips.slice(-1) : [], count: since.count - count, notBefore: now + pause, pause }
    }
    this.waitingSince = null
    this.attempts = 0
    this.save()
  }

  private load(): AccessRecord {
    const empty: AccessRecord = { snapshot: null, snapshotAt: 0, networks: {}, arrivals: {}, pending: [], dropped: 0, pendingSince: null }
    try {
      const parsed = JSON.parse(fs.readFileSync(this.options.file, 'utf8')) as Partial<AccessRecord> | null
      return typeof parsed?.snapshot === 'object' && typeof parsed.networks === 'object' && parsed.networks !== null && Array.isArray(parsed.pending) ? { ...empty, ...parsed } : empty
    }
    catch {
      // No record, or a damaged one: what is stored now becomes the starting point.
      return empty
    }
  }

  private save(): void {
    this.savedAt = Date.now()
    try {
      writeFileAtomic(this.options.file, `${JSON.stringify(this.record, null, 2)}\n`, { mode: 0o600 })
    }
    catch (error) {
      logger.warn(`could not record the access alerts, so a restart may repeat or miss one: ${errorMessage(error)}`)
    }
  }
}
