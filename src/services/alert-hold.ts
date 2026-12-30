import type { NotificationEvent } from '#src/services/notifications'
import type { QuietHours } from '#src/shared/contracts'
import fs from 'node:fs'
import { writeFileAtomic } from '#src/helpers/atomic'
import { logger } from '#src/helpers/logger'
import { errorMessage } from '#src/shared/error-message'
import { isRecord } from '#src/shared/shape'

/** One kind of alert about one thing, held back; repeats are counted, so a flapping server stays one line. */
export interface HeldAlert {
  event: NotificationEvent
  last: number
  count: number
  /** The server recovered since. */
  over?: boolean
  /** The destinations that got it. */
  told?: string[]
}

interface Snooze {
  pauseRecovery?: boolean
  until: number
  /** The newest problem swallowed, said when the snooze ends if the server is still in trouble. */
  missed?: NotificationEvent
  /** The newest deploy that failed, said whatever the server does now: the old version may run well. */
  deploy?: NotificationEvent
}

const MAX_HELD = 500

/** Local time, as a person sets it. A range past midnight wraps. */
export function isQuiet(hours: QuietHours | undefined, now: number): boolean {
  if (hours === undefined)
    return false
  const minutes = (text: string): number => Number(text.slice(0, 2)) * 60 + Number(text.slice(3))
  const [from, to] = [minutes(hours.from), minutes(hours.to)]
  const date = new Date(now)
  const at = date.getHours() * 60 + date.getMinutes()
  // Equal ends, in a file edited by hand: never.
  return from <= to ? at >= from && at < to : at >= from || at < to
}

/** What a workspace is not telling anyone yet. On disk, so a restart overnight loses nothing. */
export class AlertHold {
  private readonly snoozes = new Map<string, Snooze>()
  private readonly alerts = new Map<string, HeldAlert>()

  constructor(private readonly file: string | null) {
    this.load()
  }

  get held(): HeldAlert[] {
    return [...this.alerts.values()].sort((a, b) => a.last - b.last)
  }

  snoozedUntil(serverId: string, now = Date.now()): number | undefined {
    const until = this.snoozes.get(serverId)?.until
    return until !== undefined && until > now ? until : undefined
  }

  recoveryPaused(serverId: string): boolean {
    return this.snoozes.get(serverId)?.pauseRecovery === true && this.snoozedUntil(serverId) !== undefined
  }

  snooze(serverId: string, until: number, pauseRecovery = false): void {
    this.snoozes.set(serverId, { ...this.snoozes.get(serverId), until, pauseRecovery })
    this.save()
  }

  /** Ends snoozes, one or every expired one, and answers what each swallowed. */
  endSnoozes(which: string | { expiredAt: number }): NotificationEvent[] {
    const ended = [...this.snoozes].filter(([id, { until }]) => typeof which === 'string' ? id === which : until <= which.expiredAt)
    if (ended.length === 0)
      return []
    for (const [id] of ended) this.snoozes.delete(id)
    this.save()
    return ended.flatMap(([, { deploy, missed }]) => [deploy, missed].filter(event => event !== undefined))
  }

  /** `null`: the trouble ended by itself. */
  miss(serverId: string, event: NotificationEvent | null): void {
    const snooze = this.snoozes.get(serverId)
    if (snooze === undefined || (event === null && snooze.missed === undefined))
      return
    const { missed: _ended, ...rest } = snooze
    this.snoozes.set(serverId, event === null ? rest : event.reason === 'deploy' ? { ...snooze, deploy: event } : { ...snooze, missed: event })
    this.save()
  }

  /** The server recovered: what is held about it is news of the past, except a deploy that failed. */
  markOver(serverId: string): void {
    const alerts = this.held.filter(({ event, over }) => event.workspaceId !== undefined && event.serverId === serverId && event.reason !== 'deploy' && over !== true)
    for (const alert of alerts) alert.over = true
    if (alerts.length > 0)
      this.save()
  }

  /** `each`: another detail is another alert, not a repeat. */
  hold(event: NotificationEvent, now: number, each = false): void {
    const key = `${event.serverId}:${event.reason}${each ? `:${event.detail}` : ''}`
    const before = this.alerts.get(key)
    if (before === undefined && this.alerts.size >= MAX_HELD)
      return
    this.alerts.set(key, { event, last: now, count: (before?.count ?? 0) + 1 })
    this.save()
  }

  /** Forgets these. One held again meanwhile stays. */
  release(told: readonly HeldAlert[]): void {
    for (const [key, alert] of this.alerts) {
      if (told.includes(alert))
        this.alerts.delete(key)
    }
    this.save()
  }

  private load(): void {
    if (this.file === null)
      return
    try {
      const saved = JSON.parse(fs.readFileSync(this.file, 'utf8')) as { snoozes?: Record<string, Snooze>, held?: Record<string, HeldAlert> }
      for (const [id, snooze] of Object.entries(isRecord(saved.snoozes) ? saved.snoozes : {})) {
        if (typeof snooze?.until === 'number')
          this.snoozes.set(id, snooze)
      }
      for (const [key, alert] of Object.entries(isRecord(saved.held) ? saved.held : {})) {
        if (typeof alert?.last === 'number' && typeof alert.count === 'number' && isRecord(alert.event) && typeof alert.event.reason === 'string')
          this.alerts.set(key, alert)
      }
    }
    catch {
      // None yet, or damaged: nothing is held.
    }
  }

  private save(): void {
    if (this.file === null)
      return
    try {
      writeFileAtomic(this.file, `${JSON.stringify({ snoozes: Object.fromEntries(this.snoozes), held: Object.fromEntries(this.alerts) }, null, 2)}\n`, { mode: 0o600 })
    }
    catch (error) {
      logger.warn(`cannot save the held alerts: ${errorMessage(error)}`)
    }
  }
}
