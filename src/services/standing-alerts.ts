import type { AnnounceOutcome, NotificationEvent } from '#src/services/notifications'
import fs from 'node:fs'
import path from 'node:path'
import { writeFileAtomic } from '#src/helpers/atomic'
import { logger } from '#src/helpers/logger'
import { errorMessage } from '#src/shared/error-message'

/** One thing that is wrong now. */
export interface AlertItem {
  label: string
  /** One line: the reason. */
  detail: string
  /** What to do about it; items that share one print it once. */
  hint?: string
  /** What the item covers, kept in the record for whoever decides that it is over. */
  names?: string[]
}

/** A problem someone was told about and has not been told is over. */
export interface StandingAlert {
  label: string
  at: number
  names: string[]
}

export interface StandingAlertsOptions {
  /** The durable record: only what was delivered. */
  file: string
  announce: (event: NotificationEvent) => Promise<AnnounceOutcome>
  failed: (items: AlertItem[]) => NotificationEvent
  recovered: (items: StandingAlert[]) => NotificationEvent
}

const RETRY_MS = 5 * 60_000
const RETRY_MAX_MS = 24 * 60 * 60_000
/** How soon a problem nobody wants to hear about is offered again, for a destination added meanwhile. */
const UNWANTED_MS = 60_000
const REASON_MAX = 300

/** One line fit to leave the machine: no URL credentials or query strings (they carry signatures and tokens). */
export function reasonLine(text: string): string {
  const line = text
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, '$1***@')
    .replace(/\b([a-z][a-z0-9+.-]*:\/\/[^\s?#"']+)\?[^\s"']*/gi, '$1?***')
  return line.length <= REASON_MAX ? line : `${line.slice(0, REASON_MAX - 1)}…`
}

/** Offers one event to every notifier; delivered to anyone counts as sent. */
export async function announceAll(notifiers: Array<{ announce: (event: NotificationEvent) => Promise<AnnounceOutcome> }>, event: NotificationEvent): Promise<AnnounceOutcome> {
  const outcomes = await Promise.all(notifiers.map(notifier => notifier.announce(event)))
  if (outcomes.includes('sent'))
    return 'sent'
  return outcomes.includes('failed') ? 'failed' : 'unwanted'
}

/**
 * One message when something breaks and one when it works again, whatever restarts in between. Callers
 * say how each item stands; `tick()` sends the difference from the record, items of one moment together.
 */
export class StandingAlerts {
  private readonly told: Map<string, StandingAlert>
  /** The newest word on each item: a problem, or `null` for working. An item nobody reported yet is absent. */
  private readonly current = new Map<string, AlertItem | null>()
  private sending = false
  private attempts = 0
  private retryAt = 0
  /** Bumped when an item changes state, so a pass that was sending does not postpone the new one. */
  private revision = 0

  constructor(private readonly options: StandingAlertsOptions) {
    this.told = this.load()
  }

  standing(): ReadonlyMap<string, StandingAlert> {
    return this.told
  }

  set(id: string, item: AlertItem | null): void {
    const known = this.current.get(id)
    if (known === undefined || (known === null) !== (item === null)) {
      this.revision += 1
      this.attempts = 0
      this.retryAt = 0
    }
    this.current.set(id, item)
  }

  /** Drops an item without a message: it was removed or switched off, not repaired. */
  forget(id: string): void {
    this.current.delete(id)
    if (this.told.delete(id))
      this.save()
  }

  forgetAll(): void {
    for (const id of new Set([...this.current.keys(), ...this.told.keys()])) this.forget(id)
  }

  /** Never rejects; one pass at a time. */
  async tick(now = Date.now()): Promise<void> {
    if (this.sending || now < this.retryAt)
      return
    const raised = [...this.current].filter((entry): entry is [string, AlertItem] => entry[1] !== null && !this.told.has(entry[0]))
    const cleared = [...this.told].filter(([id]) => this.current.get(id) === null)
    if (raised.length === 0 && cleared.length === 0)
      return

    this.sending = true
    const revision = this.revision
    let wait = 0
    try {
      if (raised.length > 0) {
        const outcome = await this.send(this.options.failed(raised.map(([, item]) => item)))
        if (outcome === 'sent') {
          for (const [id, item] of raised) {
            // Forgotten while the message was on its way.
            if (this.current.has(id))
              this.told.set(id, { label: item.label, at: now, names: item.names ?? [] })
          }
          this.save()
        }
        wait = outcome === 'failed' ? this.backoff() : outcome === 'unwanted' ? UNWANTED_MS : 0
      }
      if (cleared.length > 0) {
        const outcome = await this.send(this.options.recovered(cleared.map(([, alert]) => alert)))
        if (outcome === 'failed') {
          wait = Math.max(wait, this.backoff())
        }
        else {
          // Nobody wants it: closed all the same, or a destination added later hears old news.
          for (const [id] of cleared) this.told.delete(id)
          this.save()
        }
      }
    }
    finally {
      this.sending = false
    }
    if (wait === 0)
      this.attempts = 0
    if (revision === this.revision)
      this.retryAt = now + wait
  }

  /** Doubles up to a day: a webhook that takes the message and still answers an error must not be flooded. */
  private backoff(): number {
    this.attempts += 1
    return Math.min(RETRY_MAX_MS, RETRY_MS * 2 ** (this.attempts - 1))
  }

  private async send(event: NotificationEvent): Promise<AnnounceOutcome> {
    try {
      return await this.options.announce(event)
    }
    catch (error) {
      logger.warn(`notification failed: ${errorMessage(error)}`)
      return 'failed'
    }
  }

  private load(): Map<string, StandingAlert> {
    const told = new Map<string, StandingAlert>()
    try {
      const parsed = JSON.parse(fs.readFileSync(this.options.file, 'utf8')) as { standing?: Record<string, Partial<StandingAlert> | null> }
      for (const [id, entry] of Object.entries(parsed.standing ?? {})) {
        if (typeof entry?.label === 'string' && typeof entry.at === 'number')
          told.set(id, { label: entry.label, at: entry.at, names: Array.isArray(entry.names) ? entry.names.filter(name => typeof name === 'string') : [] })
      }
    }
    catch {
      // No record, or a damaged one: at worst a standing problem is announced once more.
    }
    return told
  }

  private save(): void {
    try {
      writeFileAtomic(this.options.file, `${JSON.stringify({ standing: Object.fromEntries(this.told) }, null, 2)}\n`)
    }
    catch (error) {
      logger.warn(`could not record the alerts in ${path.basename(this.options.file)}, so a restart may repeat them: ${errorMessage(error)}`)
    }
  }
}
