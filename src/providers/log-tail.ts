import type { LogLine } from '#src/shared/contracts'
import { Buffer } from 'node:buffer'
import fs from 'node:fs'
import { Utf8Chunks } from '#src/helpers/utf8-chunks'

/**
 * Reads the JSONL a nanny writes for a persistent entry, from where it last stopped, surviving
 * rotation and truncation. The tailer holds the file open, so a rotated file is drained to EOF
 * through its descriptor before the new one is opened.
 */

/** One poll reads at most this much, so a burst cannot stall the tick. */
const MAX_BYTES_PER_READ = 256 * 1024

/** What a final drain may read in one go: a crash's whole last burst, but never an unbounded file. */
const MAX_DRAIN_BYTES = 8 * 1024 * 1024

/**
 * The window a backfill starts with, and the ceiling it may grow to: the request is in lines and
 * one line can be a whole stack trace.
 */
const BACKFILL_INITIAL_BYTES = 256 * 1024
const BACKFILL_MAX_BYTES = 8 * 1024 * 1024

/** A partial line longer than this is dropped rather than buffered without bound. */
const MAX_CARRY_CHARS = 1024 * 1024

const LOG_STREAMS = new Set(['stdout', 'stderr', 'system'])

/** `ino` is 0 on some Windows filesystems; the birth time identifies the file there. */
function identityOf(stats: fs.Stats): number {
  return stats.ino === 0 ? stats.birthtimeMs : stats.ino
}

export class LogTailer {
  private offset = 0
  private identity: number | null = null
  /** The file being read, held open so a rotation cannot take its unread tail away. */
  private fd: number | null = null
  private carry = ''
  /** The file is one byte stream: a read budget can end inside a multibyte character. */
  private readonly decoder = new Utf8Chunks()

  constructor(private readonly file: string) {}

  get position(): number {
    return this.offset
  }

  reset(): void {
    this.close()
    this.offset = 0
    this.identity = null
    this.dropCarry()
  }

  close(): void {
    if (this.fd === null)
      return
    try {
      fs.closeSync(this.fd)
    }
    catch {
    }
    this.fd = null
  }

  /**
   * The last `count` lines, with the read position moved to the end in the same operation, so a
   * line is neither replayed as news nor skipped as history.
   */
  readTailLines(count: number): LogLine[] {
    const size = this.attachAtEnd()
    if (this.fd === null || size === 0 || count <= 0)
      return []
    const handle = this.fd

    try {
      let window = Math.min(size, BACKFILL_INITIAL_BYTES)
      for (;;) {
        const start = size - window
        const buffer = Buffer.alloc(window)
        const bytes = fs.readSync(handle, buffer, 0, buffer.length, start)
        const raw = buffer.subarray(0, bytes).toString('utf8').split('\n')
        // A read that starts mid-file begins on a partial line, unless the byte before `start` is a newline.
        let partialStart = false
        if (start > 0) {
          const previous = Buffer.alloc(1)
          const readBack = fs.readSync(handle, previous, 0, 1, start - 1)
          partialStart = readBack === 1 && previous[0] !== 0x0A
        }
        const lines = (partialStart ? raw.slice(1) : raw).filter(line => line.trim().length > 0)

        // Otherwise the window was too small for lines this long: read more rather than return short.
        const grew = window < size && window < BACKFILL_MAX_BYTES
        if (lines.length >= count || !grew) {
          return lines.slice(-count)
            .map(parseLogLine)
            .filter((line): line is LogLine => line !== null)
        }

        window = Math.min(size, window * 4)
      }
    }
    catch {
      return []
    }
  }

  /** Ignore what is already in the file and follow it from here. */
  skipToEnd(): void {
    this.attachAtEnd()
  }

  read(): LogLine[] {
    const lines: LogLine[] = []
    if (this.fd === null && !this.openPath())
      return lines

    // A synchronous catch-up of a whole backlog would stall the event loop; the rest waits for the next poll.
    let budget = MAX_BYTES_PER_READ
    try {
      budget -= this.drain(budget, lines)

      // The writer rotated: switch only once the old file is read to its (now final) end.
      if (this.fd !== null && this.pathReplaced() && this.drained() && this.openPath(true))
        this.drain(budget, lines)
    }
    catch {
      // A file replaced mid-read is picked up by the next poll.
    }

    return lines
  }

  /**
   * Everything still unread, up to `maxBytes`: the last read before the tailer is dropped, so a
   * crash's final burst (the part that says why) is not cut at one poll's budget.
   */
  readRemaining(maxBytes = MAX_DRAIN_BYTES): LogLine[] {
    const lines: LogLine[] = []
    for (let rounds = Math.ceil(maxBytes / MAX_BYTES_PER_READ); rounds > 0; rounds -= 1) {
      const offset = this.offset
      const identity = this.identity
      lines.push(...this.read())
      if (this.offset === offset && this.identity === identity)
        break
    }
    return lines
  }

  private attachAtEnd(): number {
    this.close()
    this.dropCarry()
    this.offset = 0
    this.identity = null
    if (!this.openPath())
      return 0
    try {
      this.offset = fs.fstatSync(this.fd!).size
    }
    catch {
      this.close()
    }
    return this.offset
  }

  /**
   * Opens whatever the path names now. Another file starts at 0; reopening the same one keeps the
   * position. `replaced` says the caller already knows it is another file.
   */
  private openPath(replaced = false): boolean {
    let fd: number
    try {
      fd = fs.openSync(this.file, 'r')
    }
    catch {
      return false
    }
    let identity: number
    try {
      identity = identityOf(fs.fstatSync(fd))
    }
    catch {
      fs.closeSync(fd)
      return false
    }
    this.close()
    if (replaced || (this.identity !== null && identity !== this.identity)) {
      this.offset = 0
      this.dropCarry()
    }
    this.identity = identity
    this.fd = fd
    return true
  }

  /**
   * Whether the path now names a different file than the open descriptor — or none. Where `ino` is 0
   * the identity can collide, so a path smaller than the open file counts as different too.
   */
  private pathReplaced(): boolean {
    const held = fs.fstatSync(this.fd!)
    let current: fs.Stats
    try {
      current = fs.statSync(this.file)
    }
    catch {
      return true
    }
    return identityOf(current) !== identityOf(held) || current.size < held.size
  }

  private drained(): boolean {
    return this.offset >= fs.fstatSync(this.fd!).size
  }

  private drain(budget: number, lines: LogLine[]): number {
    const fd = this.fd!
    const size = fs.fstatSync(fd).size
    if (size < this.offset) {
      // Truncated in place: start over on the same file.
      this.offset = 0
      this.dropCarry()
    }
    const want = Math.min(budget, size - this.offset)
    if (want <= 0)
      return 0

    const buffer = Buffer.alloc(want)
    let consumed = 0
    while (consumed < want) {
      const bytes = fs.readSync(fd, buffer, 0, want - consumed, this.offset)
      if (bytes <= 0)
        break
      this.offset += bytes
      consumed += bytes
      this.consume(this.decoder.write(buffer.subarray(0, bytes)), lines)
    }
    return consumed
  }

  /** Forget a half-seen line (and character): the bytes that would complete it are gone. */
  private dropCarry(): void {
    this.carry = ''
    this.decoder.reset()
  }

  private consume(text: string, lines: LogLine[]): void {
    if (this.carry.length === 0) {
      this.carry = text
    }
    else {
      this.carry += text
    }

    const parts = this.carry.split('\n')
    this.carry = parts.pop() ?? ''

    for (const part of parts) {
      if (part.trim().length === 0)
        continue
      const line = parseLogLine(part)
      if (line !== null)
        lines.push(line)
    }

    if (this.carry.length > MAX_CARRY_CHARS)
      this.carry = ''
  }
}

/** Cheap structural guard: a hot path, and the writer is our own nanny. */
export function parseLogLine(raw: string): LogLine | null {
  try {
    const value = JSON.parse(raw) as Partial<LogLine>
    if (typeof value.ts !== 'number' || typeof value.text !== 'string' || typeof value.stream !== 'string')
      return null
    if (!LOG_STREAMS.has(value.stream))
      return null
    return { ts: value.ts, stream: value.stream as LogLine['stream'], text: value.text }
  }
  catch {
    // A partial line from a rotation boundary.
    return null
  }
}
