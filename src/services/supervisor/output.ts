import { Buffer } from 'node:buffer'
import fs from 'node:fs'
import path from 'node:path'
import { ensureStateDir } from '#src/helpers/paths'
import { Utf8Chunks } from '#src/helpers/utf8-chunks'

/**
 * A supervised child's stdout and stderr, as files instead of pipes: with pipes the panel is the read
 * end, and killing it `EPIPE`s the child on its next write. The child owns these descriptors; the panel
 * reads the bytes back at its own pace. They are transport, not history — kept under `.state/`, never
 * served, pruned or backed up.
 */

/** One poll reads at most this much, so a burst cannot stall the 1 Hz state frame. */
const MAX_BYTES_PER_POLL = 256 * 1024

/** How often the files are read back; a stat and one bounded read are cheaper than a watcher reopened on every truncation. */
const OUTPUT_POLL_MS = 250

export interface OutputFiles {
  stdout: string
  stderr: string
}

const STREAMS = ['stdout', 'stderr'] as const
type Stream = typeof STREAMS[number]

/** `<id>.out` / `<id>.err`: two files, so each stream keeps its own order and its own `LineSplitter`. */
export function outputFiles(stateDir: string, id: string): OutputFiles {
  return {
    stdout: path.join(stateDir, `${id}.out`),
    stderr: path.join(stateDir, `${id}.err`),
  }
}

/** Descriptors for `spawn`, plus the paths they came from. */
export interface OpenedOutput {
  files: OutputFiles
  fds: Record<Stream, number>
}

/**
 * Creates both files, dropping a previous run's bytes, and returns the descriptors to hand the child.
 * Emptied by path, not `ftruncateSync`: on Windows an `O_APPEND` descriptor cannot be truncated. `'a'`
 * is load-bearing: `O_APPEND` lands the child's next write at 0 after a runtime truncation, not past a NUL gap.
 */
export function openOutput(files: OutputFiles): OpenedOutput {
  // `ensureStateDir`, not a bare mkdir, so `.hh` itself is never created 0755.
  ensureStateDir(path.dirname(files.stdout))
  const fds = {} as Record<Stream, number>
  try {
    for (const stream of STREAMS) {
      // Empty before opening for append, so the descriptor never sees a stale length.
      try {
        fs.truncateSync(files[stream], 0)
      }
      catch (error) {
        // Created below; a file that does not exist yet has nothing to empty. Any other failure (such as
        // a directory at the path, which Windows `openSync(..., 'a')` otherwise opens as a handle) must surface.
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
          throw error
      }
      const fd = fs.openSync(files[stream], 'a', 0o600)
      if (!fs.fstatSync(fd).isFile()) {
        fs.closeSync(fd)
        throw Object.assign(new Error(`output path is not a file: ${files[stream]}`), { code: 'EISDIR' })
      }
      fds[stream] = fd
    }
  }
  catch (error) {
    for (const fd of Object.values(fds)) {
      try {
        fs.closeSync(fd)
      }
      catch {
        // Already closed.
      }
    }
    throw error
  }
  return { files, fds }
}

/** Closes the panel's copies of the descriptors; the child has its own, and these would leak one pair per restart. */
export function closeOutput(open: OpenedOutput): void {
  for (const stream of STREAMS) {
    try {
      fs.closeSync(open.fds[stream])
    }
    catch {
      // Already closed.
    }
  }
}

/** Removes both files, once the process that wrote them is known gone. */
export function removeOutputFiles(files: OutputFiles): void {
  for (const stream of STREAMS) {
    try {
      fs.rmSync(files[stream], { force: true })
    }
    catch {
      // Already gone.
    }
  }
}

interface StreamState {
  offset: number
  fd: number | null
  /** One byte stream: a bounded read can end inside a multibyte character. */
  decoder: Utf8Chunks
}

/**
 * Reads one entry's two output files back as decoded text. `onText` gets text, not lines: splitting
 * stays `LineSplitter`'s. Handles a file that does not exist yet, a split character, and a file that shrinks.
 */
export class EntryOutput {
  private readonly state: Record<Stream, StreamState> = {
    stdout: { offset: 0, fd: null, decoder: new Utf8Chunks() },
    stderr: { offset: 0, fd: null, decoder: new Utf8Chunks() },
  }

  private timer: NodeJS.Timeout | null = null
  private closed = false

  constructor(
    private readonly files: OutputFiles,
    private readonly options: {
      /** The bound above which a drained file is emptied. Read per poll, so a settings change lands. */
      capBytes: () => number
      onText: (stream: Stream, text: string) => void
      /** The reader fell behind and dropped this many bytes, so the caller can say so in the entry's log. */
      onDropped?: (stream: Stream, bytes: number) => void
      intervalMs?: number
    },
  ) {}

  start(): void {
    if (this.timer !== null || this.closed)
      return
    this.timer = setInterval(() => this.poll(), this.options.intervalMs ?? OUTPUT_POLL_MS)
    // Never hold the process open: a panel that is stopping must not wait for a poll.
    this.timer.unref()
    this.poll()
  }

  /** Drains what is left (a crashing child's last words) and releases the descriptors. */
  stop(): void {
    if (this.closed)
      return
    this.poll()
    this.closed = true
    if (this.timer !== null) {
      clearInterval(this.timer)
      this.timer = null
    }
    for (const stream of STREAMS) this.closeStream(this.state[stream])
  }

  /** One read pass over both files. Public so a test can drive it without waiting on the timer. */
  poll(): void {
    if (this.closed)
      return
    for (const stream of STREAMS) this.pollStream(stream)
  }

  private pollStream(stream: Stream): void {
    const state = this.state[stream]
    const file = this.files[stream]
    if (state.fd === null && !this.openStream(state, file))
      return

    let size: number
    try {
      size = fs.fstatSync(state.fd!).size
    }
    catch {
      this.closeStream(state)
      return
    }

    // The file shrank under us: start over. (Our own truncation below resets the offset itself.)
    if (size < state.offset) {
      state.offset = 0
      state.decoder.reset()
    }

    const cap = this.options.capBytes()

    // The writer outruns the reader: the backlog exceeds both the cap and a poll's budget, so it can never
    // drain and the file would grow without bound. Drop the oldest bytes, on a line boundary where possible.
    const behindThreshold = Math.max(cap, MAX_BYTES_PER_POLL)
    if (size - state.offset > behindThreshold) {
      const target = size - Math.floor(cap / 2)
      const aligned = this.skipToLineStart(state, target, size)
      const dropped = aligned - state.offset
      if (dropped > 0) {
        state.offset = aligned
        // The bytes that would have completed a held character are inside the discarded range.
        state.decoder.reset()
        this.options.onDropped?.(stream, dropped)
      }
    }

    if (size > state.offset) {
      const want = Math.min(MAX_BYTES_PER_POLL, size - state.offset)
      const buffer = Buffer.allocUnsafe(want)
      let filled = 0
      try {
        while (filled < want) {
          const bytes = fs.readSync(state.fd!, buffer, filled, want - filled, state.offset + filled)
          if (bytes <= 0)
            break
          filled += bytes
        }
      }
      catch {
        this.closeStream(state)
        return
      }
      if (filled > 0) {
        state.offset += filled
        const text = state.decoder.write(buffer.subarray(0, filled))
        if (text.length > 0)
          this.options.onText(stream, text)
      }
    }

    // Drained and still over the cap: empty it. Checked after the read, or a steady writer never leaves it
    // drained when checked. Lossless: every byte has been read (see `truncate`).
    if (state.offset >= this.currentSize(state) && state.offset > cap)
      this.truncate(state, file)
  }

  /** The file's size now, or the offset when it cannot be read (so the caller does not truncate). */
  private currentSize(state: StreamState): number {
    if (state.fd === null)
      return 0
    try {
      return fs.fstatSync(state.fd).size
    }
    catch {
      return state.offset
    }
  }

  /** The first byte after a newline at or after `from`, or `from` when the backlog is one unterminated line. */
  private skipToLineStart(state: StreamState, from: number, size: number): number {
    if (state.fd === null)
      return from
    const window = Math.min(MAX_BYTES_PER_POLL, size - from)
    if (window <= 0)
      return from
    const buffer = Buffer.allocUnsafe(window)
    try {
      const bytes = fs.readSync(state.fd, buffer, 0, window, from)
      const newline = buffer.subarray(0, bytes).indexOf(0x0A)
      return newline === -1 ? from : from + newline + 1
    }
    catch {
      return from
    }
  }

  /**
   * Empties a drained file over the cap. Safe because the child's descriptor is `O_APPEND`; the
   * splitter's and decoder's partial state is kept so nothing is torn. A byte written between the
   * `fstat` and this truncation is lost — a small window, accepted over an unbounded file.
   */
  private truncate(state: StreamState, file: string): void {
    if (state.fd !== null) {
      try {
        // By path, not by descriptor: this must act on the file the child appends to.
        fs.truncateSync(file, 0)
      }
      catch {
        // It vanished or cannot be written; the next poll reopens it and reads from 0.
      }
    }
    state.offset = 0
  }

  private openStream(state: StreamState, file: string): boolean {
    let fd: number
    try {
      fd = fs.openSync(file, 'r')
    }
    catch {
      // Not created yet (the child has not been spawned), or gone between two polls.
      return false
    }
    state.fd = fd
    state.offset = 0
    return true
  }

  private closeStream(state: StreamState): void {
    if (state.fd === null)
      return
    try {
      fs.closeSync(state.fd)
    }
    catch {
      // Already closed.
    }
    state.fd = null
  }
}
