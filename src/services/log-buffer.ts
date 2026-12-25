import type { Buffer } from 'node:buffer'
import type { LogLine, LogStream } from '#src/shared/contracts'
import { Utf8Chunks } from '#src/helpers/utf8-chunks'

/** A partial line past this size is emitted rather than buffered further. */
const MAX_PENDING_CHARS = 64 * 1024

/** How many *characters* the ring may hold, on top of its line count, so long lines cannot bloat the heap. */
const MAX_TOTAL_CHARS = 4 * 1024 * 1024

/** How many stderr lines are kept for a crash's summary: a short trace, not the whole log. */
const RECENT_STDERR = 32

/** Fixed-capacity line buffer; oldest lines are dropped first. */
export class LogBuffer {
  private lines: Array<LogLine | undefined> = []
  private start = 0
  private count = 0
  /** Characters held, so the byte ceiling never needs a rescan. */
  private chars = 0
  /** The newest stderr lines, kept past the ring's own eviction: they are a crash's most likely cause. */
  private stderr: LogLine[] = []

  constructor(private capacity: number) {}

  push(line: LogLine): void {
    if (line.stream === 'stderr') {
      this.stderr.push(line)
      if (this.stderr.length > RECENT_STDERR)
        this.stderr.shift()
    }
    if (this.capacity <= 0)
      return
    if (this.count === this.capacity)
      this.dropOldest()
    this.lines[(this.start + this.count) % this.capacity] = line
    this.count++
    this.chars += line.text.length
    // Drop past the ceiling too, keeping at least one line so a single oversized line is still
    // shown rather than leaving the buffer empty.
    while (this.chars > MAX_TOTAL_CHARS && this.count > 1)
      this.dropOldest()
  }

  private dropOldest(): void {
    this.chars -= this.lines[this.start]!.text.length
    // Character eviction can free many slots before the next write reaches them.
    this.lines[this.start] = undefined
    this.start = (this.start + 1) % this.capacity
    this.count--
  }

  extend(lines: LogLine[]): void {
    for (const line of lines) this.push(line)
  }

  list(limit?: number): LogLine[] {
    // Preserve slice(-limit), including zero and negative limits.
    const tail = Math.trunc(limit ?? 0)
    const offset = tail > 0 ? Math.max(0, this.count - tail) : Math.min(this.count, -tail || 0)
    const result: LogLine[] = []
    for (let i = offset; i < this.count; i++)
      result.push(this.lines[(this.start + i) % this.capacity]!)
    return result
  }

  clear(): void {
    this.lines = []
    this.start = 0
    this.count = 0
    this.chars = 0
    this.stderr = []
  }

  /** Up to the last few stderr lines, oldest first. */
  get recentStderr(): readonly LogLine[] {
    return this.stderr
  }

  get size(): number {
    return this.count
  }
}

/** Which ends of a piece are a cut inside a very long line, not a newline. */
export interface TornLine { start: boolean, end: boolean }

/**
 * Splits a chunk into complete lines, keeping a trailing partial line buffered:
 * a child writing "hel" then "lo\n" must surface one line, not two.
 */
export class LineSplitter {
  private pending = ''
  /** One splitter is one byte stream, so a character split across two chunks survives. */
  private readonly decoder = new Utf8Chunks()

  /** The held text goes on from a piece already sent without its newline. */
  private continued = false

  constructor(private readonly emit: (stream: LogStream, text: string, torn: TornLine) => void) {}

  private send(stream: LogStream, text: string, continues: boolean): void {
    const torn = { start: this.continued, end: continues }
    this.continued = continues
    this.emit(stream, text, torn)
  }

  push(stream: LogStream, chunk: string | Buffer): void {
    this.pending += this.decoder.write(chunk)
    const parts = this.pending.split('\n')
    this.pending = parts.pop() ?? ''
    for (const part of parts) this.send(stream, part.replace(/\r$/, ''), false)
    // A child that never sends a newline must not grow this without bound.
    while (this.pending.length > MAX_PENDING_CHARS) {
      this.send(stream, this.pending.slice(0, MAX_PENDING_CHARS), true)
      this.pending = this.pending.slice(MAX_PENDING_CHARS)
    }
  }

  flush(stream: LogStream): void {
    this.pending += this.decoder.end()
    if (this.pending.length === 0)
      return
    this.send(stream, this.pending.replace(/\r$/, ''), false)
    this.pending = ''
  }

  /**
   * Throws away a held partial line after a dropped backlog, so the fragment is not spliced onto the
   * first surviving line.
   */
  discard(): void {
    this.pending = ''
    this.continued = false
    this.decoder.reset()
  }
}
