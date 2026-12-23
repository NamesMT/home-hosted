import type { HistoryEvent, ServerHistory } from '#src/shared/contracts'
import fs from 'node:fs'
import { writeFileAtomic } from '#src/helpers/atomic'
import { isRecord } from '#src/shared/shape'

/** The rolling window and the total ceiling. */
const MAX_EVENTS = 5000
const SAVE_DEBOUNCE_MS = 2000
const EVENTS_IN_VIEW = 8

/** 2: a `start` records its arguments as declared. Before it they had `${VAR}` filled in, secrets included. */
const HISTORY_VERSION = 2

/**
 * The events of a parsed history file, safe to show: a `start` from any other version loses its detail.
 * `stale` means the file on disk still holds those details. Pure, for a reader with no panel.
 */
export function readableHistory(document: unknown): { events: HistoryEvent[], stale: boolean } {
  if (!isRecord(document) || !Array.isArray(document.events))
    return { events: [], stale: false }
  const stale = document.version !== HISTORY_VERSION
  // A `job-run` was written here before jobs kept their own run history; it is not a server's event.
  const events = (document.events as unknown[])
    .filter((event): event is HistoryEvent & Record<string, unknown> => isRecord(event) && event.type !== 'job-run')
    .map(event => stale && event.type === 'start' ? { ...event, detail: '' } : event)
  return { events, stale }
}

/**
 * Bounded event log per server, persisted as JSON. Uptime is derived from recorded runtimes (each
 * exit stores how long the process was up) rather than from sampling.
 */
export class HistoryStore {
  private events: HistoryEvent[] = []
  private saveTimer: NodeJS.Timeout | null = null
  private loaded = false
  /** Bumped on every record, so readers can cache their summaries. */
  private version = 0

  constructor(private readonly file: string) {}

  get revision(): number {
    return this.version
  }

  load(): void {
    if (this.loaded)
      return
    this.loaded = true
    try {
      const { events, stale } = readableHistory(JSON.parse(fs.readFileSync(this.file, 'utf8')))
      this.events = events.slice(-MAX_EVENTS)
      // At once, not on the next event: an idle server's old start could stay on disk for months.
      if (stale)
        this.save()
    }
    catch {
      this.events = []
    }
  }

  record(serverId: string, event: Omit<HistoryEvent, 'serverId' | 'ts'>, ts = Date.now()): void {
    this.load()
    this.events.push({ serverId, ts, ...event })
    this.version += 1
    if (this.events.length > MAX_EVENTS)
      this.events = this.events.slice(-MAX_EVENTS)
    this.scheduleSave()
  }

  all(): HistoryEvent[] {
    this.load()
    return [...this.events]
  }

  /** Drops every event for a removed server, so a re-added id does not inherit its history. */
  forget(serverId: string): void {
    this.load()
    const kept = this.events.filter(event => event.serverId !== serverId)
    if (kept.length === this.events.length)
      return
    this.events = kept
    this.version += 1
    this.scheduleSave()
  }

  /** When a server last recorded an event of one type, or `null`. */
  lastEventAt(serverId: string, type: HistoryEvent['type']): number | null {
    this.load()
    for (let index = this.events.length - 1; index >= 0; index -= 1) {
      const event = this.events[index]!
      if (event.serverId === serverId && event.type === type)
        return event.ts
    }
    return null
  }

  /** `runningSince` adds the in-flight up-interval so a long-running server shows its real ratio. */
  summarize(serverId: string, windowMs: number, now = Date.now(), runningSince: number | null = null): ServerHistory {
    this.load()
    const since = now - windowMs
    const mine = this.events.filter(event => event.serverId === serverId)
    const recent = mine.filter(event => event.ts >= since)

    // Only the part of each run inside the window counts: clip its start against `since`.
    let upMs = 0
    for (const event of recent) {
      if (event.runtimeMs === undefined)
        continue
      const startedAt = event.ts - event.runtimeMs
      upMs += event.ts - Math.max(startedAt, since)
    }
    if (runningSince !== null)
      upMs += Math.max(0, now - Math.max(runningSince, since))

    // The ratio is over the part of the window this server existed for.
    const firstSeen = Math.min(...mine.map(event => event.ts - (event.runtimeMs ?? 0)), runningSince ?? now)
    const observedMs = Math.max(1, now - Math.max(since, firstSeen))

    const lastCrash = [...mine].reverse().find(event => event.type === 'crash')
    const lastExit = [...mine].reverse().find(event => event.type === 'exit' || event.type === 'crash')

    return {
      windowMs,
      uptimeRatio: mine.length === 0 ? null : Math.max(0, Math.min(1, upMs / observedMs)),
      restarts: recent.filter(event => event.type === 'start').length,
      crashes: recent.filter(event => event.type === 'crash').length,
      forcedRestarts: recent.filter(event => event.type === 'forced-restart').length,
      lastCrashAt: lastCrash?.ts ?? null,
      lastExitAt: lastExit?.ts ?? null,
      lastRuntimeMs: lastExit?.runtimeMs ?? null,
      events: recent.slice(-EVENTS_IN_VIEW),
    }
  }

  /** Flushes a pending save only: a store never read holds `[]`, and saving it would empty the file. */
  dispose(): void {
    if (this.saveTimer === null)
      return
    clearTimeout(this.saveTimer)
    this.saveTimer = null
    this.save()
  }

  private scheduleSave(): void {
    if (this.saveTimer !== null)
      return
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null
      this.save()
    }, SAVE_DEBOUNCE_MS)
    this.saveTimer.unref()
  }

  private save(): void {
    try {
      writeFileAtomic(this.file, `${JSON.stringify({ version: HISTORY_VERSION, events: this.events })}\n`, { mode: 0o600 })
    }
    catch {
      // History is best-effort; never let it break supervision.
    }
  }
}
