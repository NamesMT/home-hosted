import type { LogLine } from '#src/shared/contracts'
import { logger } from '#src/helpers/logger'
import { LogTailer } from '#src/providers/log-tail'
import { errorMessage } from '#src/shared/error-message'

/**
 * Live logs for persistent entries, whose output the nanny writes to a file the panel reads back.
 * Polling rather than `fs.watch`: the file is rotated (renamed) under us.
 */

const TAIL_INTERVAL_MS = 250

export interface LogRelayOptions {
  onLines: (serverId: string, lines: LogLine[]) => void
  intervalMs?: number
  isWatched?: (serverId: string) => boolean
}

export class LogRelay {
  private readonly followed = new Map<string, { file: string, tailer: LogTailer, quiet: number, skip: number }>()
  private timer: NodeJS.Timeout | null = null
  private closed = false

  constructor(private readonly options: LogRelayOptions) {}

  /**
   * Idempotent. With `backfill`, the last lines on disk are returned and the live position is set
   * past them by the same tailer, so no line is both history and news.
   */
  follow(serverId: string, file: string, options: { backfill?: number } = {}): LogLine[] {
    if (this.closed)
      return []

    const current = this.followed.get(serverId)
    if (current !== undefined && current.file === file)
      return []

    current?.tailer.close()
    const tailer = new LogTailer(file)
    const backfill = options.backfill ?? 0
    const history = backfill > 0 ? tailer.readTailLines(backfill) : []
    if (backfill <= 0)
      tailer.skipToEnd()

    this.followed.set(serverId, { file, tailer, quiet: 0, skip: 0 })
    this.start()
    return history
  }

  /** Stops following and hands back what is still unread — often the child's crash output. */
  unfollow(serverId: string): LogLine[] {
    const current = this.followed.get(serverId)
    const rest = current === undefined ? [] : current.tailer.readRemaining()
    // The tailer holds its file open; on Windows that would keep a deleted name in place.
    current?.tailer.close()
    this.followed.delete(serverId)
    if (this.followed.size === 0)
      this.stopTimer()
    return rest
  }

  dispose(): void {
    this.closed = true
    for (const { tailer } of this.followed.values()) tailer.close()
    this.followed.clear()
    this.stopTimer()
  }

  private start(): void {
    if (this.timer !== null)
      return
    this.timer = setInterval(() => {
      // A throw here must not take down the timer every persistent entry's log depends on.
      try {
        this.poll()
      }
      catch (error) {
        logger.warn(`tail failed: ${errorMessage(error)}`)
      }
    }, this.options.intervalMs ?? TAIL_INTERVAL_MS)
    this.timer.unref()
  }

  private stopTimer(): void {
    if (this.timer !== null)
      clearInterval(this.timer)
    this.timer = null
  }

  private poll(): void {
    for (const [serverId, entry] of this.followed) {
      if (entry.skip > 0 && !this.options.isWatched?.(serverId)) {
        entry.skip--
        continue
      }
      const lines = entry.tailer.read()
      if (lines.length > 0) {
        entry.quiet = entry.skip = 0
        this.options.onLines(serverId, lines)
      }
      else if (this.options.intervalMs === undefined) {
        // One shared 250 ms timer. After 2 s quiet read every second, after 10 s every 2 s.
        // A viewer bypasses the delay on the very next tick. Explicit intervals stay fixed.
        entry.quiet++
        entry.skip = entry.quiet >= 16 ? 7 : entry.quiet >= 8 ? 3 : 0
      }
    }
  }
}
