import type { FSWatcher } from 'node:fs'
import fs from 'node:fs'
import path from 'node:path'
import { asNoRequest } from '#src/config/change-log'

/**
 * Tells the caller when the config file *may* have changed; the store decides whether it did. The
 * directory is watched because editors rename a temp file over the target, replacing the inode. A
 * slow poll backs `fs.watch`, which is not dependable on network mounts.
 */

export interface ConfigWatchOptions {
  file: string
  onChange: () => void
  debounceMs?: number
  /** Backup poll interval in ms; 0 turns the poll off. */
  pollMs?: number
  onError?: (error: unknown) => void
}

const DEFAULT_DEBOUNCE_MS = 150
const DEFAULT_POLL_MS = 2000

export class ConfigWatch {
  private readonly debounceMs: number
  private readonly pollMs: number
  private watcher: FSWatcher | null = null
  private debounceTimer: NodeJS.Timeout | null = null
  private pollTimer: NodeJS.Timeout | null = null
  private disposed = false

  constructor(private readonly options: ConfigWatchOptions) {
    this.debounceMs = options.debounceMs ?? DEFAULT_DEBOUNCE_MS
    this.pollMs = options.pollMs ?? DEFAULT_POLL_MS
  }

  start(): void {
    if (this.disposed || this.watcher !== null)
      return

    try {
      this.watcher = fs.watch(path.dirname(this.options.file), (_event, filename) => {
        // Only our file, compared by basename: a platform (macOS) may hand back a path.
        if (filename !== null && path.basename(filename) !== path.basename(this.options.file))
          return
        this.schedule()
      })
      this.watcher.on('error', (error) => {
        // A watch can die with its mount; the poll carries the file.
        this.options.onError?.(error)
        this.closeWatcher()
      })
      this.watcher.unref()
    }
    catch (error) {
      this.options.onError?.(error)
    }

    if (this.pollMs > 0) {
      this.pollTimer = setInterval(() => this.check(), this.pollMs)
      this.pollTimer.unref()
    }
  }

  check(): void {
    this.schedule()
  }

  dispose(): void {
    this.disposed = true
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer)
      this.debounceTimer = null
    }
    if (this.pollTimer !== null) {
      clearInterval(this.pollTimer)
      this.pollTimer = null
    }
    this.closeWatcher()
  }

  private schedule(): void {
    if (this.disposed || this.debounceTimer !== null)
      return
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null
      if (!this.disposed)
        asNoRequest(this.options.onChange)
    }, this.debounceMs)
    this.debounceTimer.unref()
  }

  private closeWatcher(): void {
    this.watcher?.close()
    this.watcher = null
  }
}
