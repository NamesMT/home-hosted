import type { UpdateRecord } from '#src/helpers/update-notice'
import type { UpdateView } from '#src/shared/contracts'
import { writeFileAtomic } from '#src/helpers/atomic'
import { readUpdateRecord, updateView } from '#src/helpers/update-notice'
import { fetchLatestRelease } from '#src/providers/npm-registry'
import { errorMessage } from '#src/shared/error-message'

const HOUR_MS = 60 * 60 * 1000
/** 20–28 h apart, so panels started together do not keep asking together. */
const MIN_INTERVAL_MS = 20 * HOUR_MS
const JITTER_MS = 8 * HOUR_MS

export interface UpdateCheckOptions {
  /** `control.updateCheck`, read per tick so a save or a hand edit applies at once. */
  enabled: () => boolean
  /** Where the last answer is kept, so a restart does not ask again. */
  file: string
  running: string
  url?: string
  timeoutMs?: number
  random?: () => number
}

/**
 * Asks the npm registry about once a day whether a newer release is out, and only while the person
 * switched it on. It informs: nothing is downloaded or installed. A failure is kept for the settings
 * page and is neither logged nor notified.
 */
export class UpdateCheckService {
  private record: UpdateRecord | null
  private currentView: UpdateView
  private inFlight: AbortController | null = null

  constructor(private readonly options: UpdateCheckOptions) {
    this.record = readUpdateRecord(options.file)
    this.currentView = updateView(this.record, options.running)
  }

  /** `undefined` while the check is off, so the frame carries nothing. */
  get view(): UpdateView | undefined {
    return this.options.enabled() ? this.currentView : undefined
  }

  /** Never rejects; resolves once a check this call started is over. */
  async tick(now = Date.now()): Promise<void> {
    if (!this.options.enabled()) {
      this.inFlight?.abort()
      return
    }
    if (this.inFlight !== null || !this.isDue(now))
      return

    const controller = new AbortController()
    this.inFlight = controller
    const nextAt = now + MIN_INTERVAL_MS + Math.floor((this.options.random ?? Math.random)() * JITTER_MS)
    let next: UpdateRecord
    try {
      const release = await fetchLatestRelease({ signal: controller.signal, url: this.options.url, timeoutMs: this.options.timeoutMs })
      next = { nextAt, checkedAt: now, latest: release.version, notes: release.notes, error: null }
    }
    catch (error) {
      next = { checkedAt: null, latest: null, notes: [], ...this.record, nextAt, error: errorMessage(error) }
    }
    finally {
      this.inFlight = null
    }
    // Switched off, or the panel is stopping: the answer is not wanted.
    if (controller.signal.aborted)
      return
    this.record = next
    this.currentView = updateView(next, this.options.running)
    try {
      writeFileAtomic(this.options.file, `${JSON.stringify(next, null, 2)}\n`)
    }
    catch {
      // This run still knows the answer; only a restart would ask again.
    }
  }

  dispose(): void {
    this.inFlight?.abort()
  }

  /** A `nextAt` further out than any check sets one means the clock moved back. */
  private isDue(now: number): boolean {
    return this.record === null || now >= this.record.nextAt || this.record.nextAt - now > MIN_INTERVAL_MS + JITTER_MS
  }
}
