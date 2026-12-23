import { Buffer } from 'node:buffer'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { identityOf } from '#src/helpers/file-identity'
import { Utf8Chunks } from '#src/helpers/utf8-chunks'

/** The panel's console log — the file `up` redirects the daemon's stdout/stderr into. */

const LOG_ROTATE_BYTES = 5 * 1024 * 1024
const BLOCK_BYTES = 64 * 1024

export function rotateLog(file: string): void {
  try {
    if (fs.statSync(file).size < LOG_ROTATE_BYTES)
      return
    fs.rmSync(`${file}.1`, { force: true })
    fs.renameSync(file, `${file}.1`)
  }
  catch {
  }
}

/**
 * Rotate a log an inherited descriptor still writes to: copy the tail aside and truncate in place.
 *
 * Truncating keeps the inode, so a running writer continues into the active file. Renaming cannot:
 * on POSIX an open descriptor follows the inode into the backup, and on Windows the rename fails
 * outright while the handle is open. The copy is bounded, read in blocks, because the unreadable
 * middle of a runaway log is worth less than rotation that keeps working.
 */
export function rotateInPlace(file: string, keepBytes = LOG_ROTATE_BYTES): void {
  let handle: number
  try {
    handle = fs.openSync(file, 'r+')
  }
  catch {
    // No active file: nothing to rotate, and creating one would hide the caller's mistake.
    return
  }

  try {
    const size = fs.fstatSync(handle).size
    if (size < LOG_ROTATE_BYTES)
      return
    const from = Math.max(0, size - keepBytes)
    // Write then chmod: `mode` only applies when the file is created, and a backup left at 0644 would
    // publish whatever a first boot put on stderr.
    fs.writeFileSync(`${file}.1`, readRange(handle, from, size - from))
    fs.chmodSync(`${file}.1`, 0o600)
    // Truncate, never unlink: an unlinked inode keeps taking writes nobody can read.
    fs.ftruncateSync(handle, 0)
  }
  finally {
    fs.closeSync(handle)
  }
}

/** A byte range of an open file, read in blocks so a huge log never has to fit in memory at once. */
function readRange(handle: number, start: number, length: number): Buffer {
  const block = Math.min(length, 1024 * 1024)
  const buffer = Buffer.alloc(block)
  const chunks: Buffer[] = []
  let offset = start
  while (offset < start + length) {
    const want = Math.min(block, start + length - offset)
    const read = fs.readSync(handle, buffer, 0, want, offset)
    if (read === 0)
      break
    chunks.push(Buffer.from(buffer.subarray(0, read)))
    offset += read
  }
  return Buffer.concat(chunks)
}

/**
 * The last `lines` lines, or `''`. Split on the trailing newline, or the empty last element counts
 * as a line.
 */
export function tailLog(file: string, lines = 15): string {
  return withoutTrailingBlank(readLogLines(file)).slice(-lines).join('\n')
}

function readLogLines(file: string): string[] {
  try {
    return fs.readFileSync(file, 'utf8').split('\n')
  }
  catch {
    return []
  }
}

function withoutTrailingBlank(lines: string[]): string[] {
  return lines.at(-1) === '' ? lines.slice(0, -1) : lines
}

/**
 * The last `lines` lines across the whole rotation, oldest first, reading only the tail when it can.
 * `end` leaves out what the current file has past that byte.
 */
export function readLog(file: string, lines: number, end = Number.POSITIVE_INFINITY): string[] {
  return readRotated(file, lines, end)
}

/** Every line of the whole rotation, oldest first, holding one block at a time. Unreadable files are skipped. */
export function* logLines(file: string, end = Number.POSITIVE_INFINITY): Generator<string> {
  // One decoder and one partial line for all files: a rotation's unterminated last line joins the next file's first.
  const decoder = new Utf8Chunks()
  let pending = ''
  for (const candidate of rotationFiles(file).reverse()) {
    for (const block of blocksOf(candidate, candidate === file ? end : Number.POSITIVE_INFINITY)) {
      const parts = decoder.write(block).split('\n')
      parts[0] = pending + parts[0]!
      pending = parts.pop()!
      yield* parts
    }
  }
  pending += decoder.end()
  if (pending.length > 0)
    yield pending
}

function* blocksOf(file: string, end: number): Generator<Buffer> {
  let handle: number
  try {
    handle = fs.openSync(file, 'r')
  }
  catch {
    return
  }
  try {
    for (let offset = 0; offset < end;) {
      const block = Buffer.alloc(Math.min(BLOCK_BYTES, end - offset))
      let read = 0
      try {
        read = fs.readSync(handle, block, 0, block.length, offset)
      }
      catch {
      }
      if (read === 0)
        return
      offset += read
      yield block.subarray(0, read)
    }
  }
  finally {
    fs.closeSync(handle)
  }
}

/**
 * Does this log exist — the current file or any rotation? An empty log is still a log, and a log
 * that has just rotated has no current file until the next write.
 */
export function logExists(file: string): boolean {
  return rotationFiles(file).length > 0
}

/**
 * The last `lines` lines of one file, read backwards in blocks. Empty when there is nothing, `null`
 * when the file cannot be read. Bytes, not text: a block boundary can fall inside a character.
 * A leading fragment is harmless: at least `lines` full lines follow it.
 */
function readTail(file: string, lines: number, limit: number): Buffer | null {
  let handle: number
  try {
    handle = fs.openSync(file, 'r')
  }
  catch {
    return Buffer.alloc(0)
  }

  try {
    const size = Math.min(fs.fstatSync(handle).size, limit)
    if (size === 0)
      return Buffer.alloc(0)
    let end = size
    const blocks: Buffer[] = []
    let newlines = 0

    // `lines + 1` separators, because a file's own trailing newline terminates no line.
    while (end > 0 && newlines < lines + 1) {
      const start = Math.max(0, end - BLOCK_BYTES)
      const length = end - start
      const buffer = Buffer.alloc(length)
      fs.readSync(handle, buffer, 0, length, start)
      blocks.unshift(buffer)
      newlines += countNewlines(buffer)
      end = start
    }

    return Buffer.concat(blocks)
  }
  catch {
    return null
  }
  finally {
    fs.closeSync(handle)
  }
}

/**
 * The last `lines` lines across `<id>.log`, `<id>.log.1` … `<id>.log.<keep>`. Listed from the
 * directory, not from `keep`: a rotation above a lowered ceiling still exists until the next prune.
 */
function readRotated(file: string, lines: number, end: number): string[] {
  const files = rotationFiles(file)
  if (files.length === 0)
    return []

  if (lines <= 0)
    return [...logLines(file, end)]

  // Concatenate bytes, not arrays of lines: a rotation's unterminated last line joins the next file's first.
  const chunks: Buffer[] = []
  let newlines = 0
  for (const candidate of files) {
    const chunk = readTail(candidate, lines + 1, candidate === file ? end : Number.POSITIVE_INFINITY)
    // A file that exists but cannot be read: fall back to reading everything.
    if (chunk === null)
      return [...logLines(file, end)]
    chunks.unshift(chunk)
    newlines += countNewlines(chunk)
    if (newlines >= lines + 1)
      break
  }
  return withoutTrailingBlank(Buffer.concat(chunks).toString('utf8').split('\n')).slice(-lines)
}

/** The files one log is spread across, newest first, numerically ordered (`.10` after `.2`). */
function rotationFiles(file: string): string[] {
  const dir = path.dirname(file)
  const base = path.basename(file)
  const prefix = `${base}.`

  let names: string[]
  try {
    names = fs.readdirSync(dir)
  }
  catch {
    return fs.existsSync(file) ? [file] : []
  }

  const rotated = names
    .filter(name => name.startsWith(prefix))
    .map(name => ({ name, index: Number(name.slice(prefix.length)) }))
    .filter(entry => Number.isInteger(entry.index) && entry.index >= 1)
    .sort((left, right) => left.index - right.index)
    .map(entry => path.join(dir, entry.name))

  return fs.existsSync(file) ? [file, ...rotated] : rotated
}

function countNewlines(bytes: Buffer): number {
  let count = 0
  for (let index = bytes.indexOf(10); index !== -1; index = bytes.indexOf(10, index + 1))
    count += 1
  return count
}

/**
 * Prints the last `lines` of the log, then whatever is appended, until the signal arrives.
 *
 * Polled rather than watched: `fs.watch` is undependable on some filesystems. `read` replaces the
 * opening lines; it is given the byte the following starts from, so no line is missed or repeated.
 */
export async function followLog(
  file: string,
  lines: number,
  write: (chunk: string) => void,
  pollMs = 250,
  read: (end: number) => string[] = end => readLog(file, lines, end),
): Promise<void> {
  const follower = new LogFollower(file, write)
  const initial = read(follower.skipToEnd())
  if (initial.length > 0)
    write(`${initial.join('\n')}\n`)

  let stopped = false
  const stop = (): void => {
    stopped = true
  }
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)

  try {
    for (;;) {
      await new Promise(resolve => setTimeout(resolve, pollMs))
      if (stopped)
        break
      try {
        follower.poll()
      }
      catch {
        // A file replaced mid-read is picked up by the next poll.
      }
    }
  }
  finally {
    follower.close()
    process.removeListener('SIGINT', stop)
    process.removeListener('SIGTERM', stop)
  }
}

/** Enough of what was last read to find that place again in a rotation's copy. */
const SEEN_BYTES = 1024

/** Reads what a log gains, across both rotations: a rename (server logs) and a truncation in place (the console). */
class LogFollower {
  /** Held open, so a renamed file is still read to its end. */
  private handle: number | null = null
  private offset = 0
  private seen: Buffer = Buffer.alloc(0)
  /** A read can end inside a character, which the next one completes. */
  private readonly decoder = new Utf8Chunks()

  constructor(private readonly file: string, private readonly write: (chunk: string) => void) {}

  /** Follow from here on; returns the byte that is. */
  skipToEnd(): number {
    if (!this.open())
      return 0
    this.offset = fs.fstatSync(this.handle!).size
    const from = Math.max(0, this.offset - SEEN_BYTES)
    this.seen = readRange(this.handle!, from, this.offset - from)
    return this.offset
  }

  poll(): void {
    if (this.handle === null && !this.open())
      return
    const replaced = this.replaced()
    // After the check: a file found renamed gets no more writes, so this reads all of it.
    this.drain()
    if (replaced && this.open())
      this.drain()
  }

  close(): void {
    if (this.handle !== null)
      fs.closeSync(this.handle)
    this.handle = null
  }

  private open(): boolean {
    let next: number
    try {
      next = fs.openSync(this.file, 'r')
    }
    catch {
      return false
    }
    this.close()
    this.handle = next
    this.offset = 0
    return true
  }

  private replaced(): boolean {
    const now = fs.statSync(this.file, { throwIfNoEntry: false })
    return now === undefined || identityOf(now) !== identityOf(fs.fstatSync(this.handle!))
  }

  private drain(): void {
    const { size } = fs.fstatSync(this.handle!)
    if (size < this.offset) {
      this.offset = 0
      const rest = this.unseenInCopy()
      if (rest === null)
        this.decoder.reset()
      else
        this.emit(rest)
    }
    if (size === this.offset)
      return
    const bytes = readRange(this.handle!, this.offset, size - this.offset)
    this.offset += bytes.length
    this.emit(bytes)
  }

  /** What `rotateInPlace` copied to `.1` past the bytes already read, or `null` when they are not in it. */
  private unseenInCopy(): Buffer | null {
    try {
      const copy = fs.readFileSync(`${this.file}.1`)
      const at = copy.lastIndexOf(this.seen)
      return at === -1 ? null : copy.subarray(at + this.seen.length)
    }
    catch {
      return null
    }
  }

  /** Written exactly as read, fragments and blank lines included, as `tail -f` does. */
  private emit(bytes: Buffer): void {
    if (bytes.length === 0)
      return
    this.seen = Buffer.concat([this.seen, bytes]).subarray(-SEEN_BYTES)
    this.write(this.decoder.write(bytes))
  }
}
