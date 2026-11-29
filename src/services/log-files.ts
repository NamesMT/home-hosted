import type { LogLine, LogsConfig } from '#src/shared/contracts'
import { Buffer } from 'node:buffer'
import fs from 'node:fs'
import path from 'node:path'
import { ensureStateDir } from '#src/helpers/paths'
import { parseLogLine } from '#src/providers/log-tail'

/**
 * Append-only JSONL per server, rotated by size. Writes are batched on a short timer so a chatty
 * child cannot turn into a syscall per line.
 */
const FLUSH_INTERVAL_MS = 250
const MAX_PENDING_LINES = 500
const READ_CHUNK_BYTES = 256 * 1024

export interface LogFileInfo {
  name: string
  sizeBytes: number
}

export interface AppendOptions {
  /** `false` while another process (a persistent entry's nanny) owns this file's rotation. */
  rotate?: boolean
}

export class LogFiles {
  private readonly pending = new Map<string, LogLine[]>()
  private readonly noRotate = new Set<string>()
  private timer: NodeJS.Timeout | null = null
  private closed = false

  constructor(
    private readonly dir: string,
    private readonly getConfig: () => LogsConfig,
  ) {}

  get directory(): string {
    return this.dir
  }

  /** The retention a nanny has to apply itself, on the same files. */
  get config(): LogsConfig {
    return this.getConfig()
  }

  append(serverId: string, line: LogLine, options: AppendOptions = {}): void {
    if (this.closed || !this.getConfig().persist)
      return
    if (options.rotate === false)
      this.noRotate.add(serverId)

    const bucket = this.pending.get(serverId) ?? []
    bucket.push(line)
    this.pending.set(serverId, bucket)

    if (bucket.length >= MAX_PENDING_LINES) {
      this.flush()
      return
    }
    this.timer ??= setTimeout(() => {
      this.timer = null
      this.flush()
    }, FLUSH_INTERVAL_MS)
    this.timer.unref()
  }

  flush(): void {
    if (this.pending.size === 0)
      return

    const batches = [...this.pending.entries()]
    const noRotate = new Set(this.noRotate)
    this.pending.clear()
    this.noRotate.clear()

    for (const [serverId, lines] of batches) {
      try {
        this.write(serverId, lines, !noRotate.has(serverId))
      }
      catch {
        // Logging must never take the control plane down.
      }
    }
  }

  info(serverId: string): { enabled: boolean, sizeBytes: number, files: LogFileInfo[] } {
    const config = this.getConfig()
    const files: LogFileInfo[] = []
    let sizeBytes = 0

    if (!config.persist)
      return { enabled: false, sizeBytes, files }

    for (const file of this.retained(serverId)) {
      try {
        const stats = fs.statSync(file)
        files.push({ name: path.basename(file), sizeBytes: stats.size })
        // The whole retained set, not just the newest file.
        sizeBytes += stats.size
      }
      catch {
        // Not there yet.
      }
    }

    return { enabled: config.persist, sizeBytes, files }
  }

  /**
   * Reads the last `tail` lines across every retained file, newest first. With `persist` off nothing
   * is served, even though a persistent entry's nanny still writes its file as the log's transport.
   */
  async readTail(serverId: string, tail: number): Promise<LogLine[]> {
    if (!this.getConfig().persist)
      return []

    const sources = this.retained(serverId)
    const parts: LogLine[][] = []
    let found = 0

    for (const file of sources) {
      if (found >= tail)
        break
      const chunk = await readFileTail(file, tail - found)
      parts.unshift(chunk)
      found += chunk.length
    }

    return parts.flat().slice(-tail)
  }

  clear(serverId: string): void {
    // Otherwise `flush()` writes the unflushed batch straight back.
    this.pending.delete(serverId)
    this.noRotate.delete(serverId)
    // Every file this id has, including rotations above a since-lowered `keep`.
    for (const file of this.ownedFiles(serverId)) {
      try {
        fs.rmSync(file, { force: true })
      }
      catch {
        // Nothing to remove.
      }
    }
  }

  /** Drops rotations above the current `keep`, for every server, now — not only on the next rotation. */
  prune(): void {
    let names: string[]
    try {
      names = fs.readdirSync(this.dir)
    }
    catch {
      return
    }

    const ids = new Set<string>()
    for (const name of names) {
      // `<id>.log` or `<id>.log.<n>`; the id charset has no dot, so the first dot ends it.
      const dot = name.indexOf('.log')
      if (dot > 0 && (name.length === dot + 4 || name.startsWith('.log.', dot)))
        ids.add(name.slice(0, dot))
    }
    for (const id of ids) this.pruneServer(id)
  }

  dispose(): void {
    this.closed = true
    if (this.timer !== null)
      clearTimeout(this.timer)
    this.timer = null
    this.flush()
  }

  private write(serverId: string, lines: LogLine[], rotate = true): void {
    const { maxBytes } = this.getConfig()
    const file = this.currentPath(serverId)
    ensureStateDir(this.dir)

    // Split at the size limit, or a large batch sails past maxBytes before the next rotation check.
    let encoded: string[] = []
    let bytes = 0

    const commit = (): void => {
      if (encoded.length === 0)
        return
      const payload = `${encoded.join('\n')}\n`
      const currentSize = fs.existsSync(file) ? fs.statSync(file).size : 0
      if (rotate && currentSize + Buffer.byteLength(payload) > maxBytes)
        this.rotate(serverId)
      fs.appendFileSync(this.currentPath(serverId), payload)
      encoded = []
      bytes = 0
    }

    for (const line of lines) {
      const json = JSON.stringify(line)
      const size = Buffer.byteLength(json) + 1
      if (bytes > 0 && bytes + size > maxBytes)
        commit()
      encoded.push(json)
      bytes += size
    }

    commit()
  }

  /** Drops this id's rotations numbered above `keep`, left over from a higher ceiling. */
  private pruneServer(serverId: string): void {
    const { keep } = this.getConfig()
    const current = this.currentPath(serverId)
    for (const file of this.ownedFiles(serverId)) {
      if (file === current)
        continue
      const index = Number(file.slice(current.length + 1))
      if (!Number.isInteger(index) || index <= keep)
        continue
      try {
        fs.rmSync(file, { force: true })
      }
      catch {
        // Already gone.
      }
    }
  }

  private rotate(serverId: string): void {
    const { keep } = this.getConfig()
    this.pruneServer(serverId)
    for (let index = keep - 1; index >= 1; index--) {
      const from = this.rotatedPath(serverId, index)
      if (!fs.existsSync(from))
        continue
      fs.renameSync(from, this.rotatedPath(serverId, index + 1))
    }
    if (fs.existsSync(this.currentPath(serverId))) {
      fs.renameSync(this.currentPath(serverId), this.rotatedPath(serverId, 1))
    }
  }

  private currentPath(serverId: string): string {
    return path.join(this.dir, `${serverId}.log`)
  }

  private rotatedPath(serverId: string, index: number): string {
    return path.join(this.dir, `${serverId}.log.${index}`)
  }

  /** Every file this id owns on disk, newest first — from the directory, not `keep`, which can lag it. */
  private ownedFiles(serverId: string): string[] {
    const current = this.currentPath(serverId)
    const prefix = `${serverId}.log.`
    let names: string[]
    try {
      names = fs.readdirSync(this.dir)
    }
    catch {
      return fs.existsSync(current) ? [current] : []
    }

    // `.log.1`, `.log.2`, … in numeric order — a plain string sort puts `.10` before `.2`.
    const rotated = names
      .filter(name => name.startsWith(prefix))
      .map(name => ({ name, index: Number(name.slice(prefix.length)) }))
      .filter(entry => Number.isInteger(entry.index) && entry.index >= 1)
      .sort((a, b) => a.index - b.index)
      .map(entry => path.join(this.dir, entry.name))

    return fs.existsSync(current) ? [current, ...rotated] : rotated
  }

  /** The files `keep` still covers, newest first; the current file is never counted against `keep`. */
  private retained(serverId: string): string[] {
    const { keep } = this.getConfig()
    const owned = this.ownedFiles(serverId)
    if (owned.length === 0)
      return []
    const [current, ...rotated] = owned
    const covered = rotated.slice(0, keep)
    return current === undefined ? covered : [current, ...covered]
  }
}

/**
 * The last `tail` parseable lines of one file, oldest first. Reads backwards one chunk at a time,
 * carrying a split line into the next (older) chunk, so every byte is read once. Cutting on the `\n`
 * byte never splits a UTF-8 character. Blank, torn and unparseable lines are skipped.
 */
async function readFileTail(file: string, tail: number): Promise<LogLine[]> {
  if (tail <= 0)
    return []
  let handle: fs.promises.FileHandle
  try {
    handle = await fs.promises.open(file, 'r')
  }
  catch {
    return []
  }

  const found: LogLine[] = [] // newest first
  const take = (bytes: Buffer): void => {
    const text = bytes.toString('utf8')
    if (text.trim().length === 0)
      return
    // Checked, not cast: a hand-edited or torn line is skipped.
    const parsed = parseLogLine(text)
    if (parsed !== null)
      found.push(parsed)
  }

  try {
    let end = (await handle.stat()).size
    // The start of the line the newer chunks began in the middle of, newest piece last.
    let carry: Buffer[] = []
    while (end > 0 && found.length < tail) {
      const start = Math.max(0, end - READ_CHUNK_BYTES)
      const chunk = Buffer.allocUnsafe(end - start)
      let filled = 0
      while (filled < chunk.length) {
        const { bytesRead } = await handle.read(chunk, filled, chunk.length - filled, start + filled)
        if (bytesRead <= 0)
          break
        filled += bytesRead
      }
      // A file shrunk under the read: what was not filled is not data.
      const bytes = chunk.subarray(0, filled)
      end = start

      let lineEnd = bytes.length
      let newline = bytes.lastIndexOf(0x0A, lineEnd - 1)
      if (newline === -1) {
        carry.unshift(bytes)
        continue
      }
      // The newest line here continues into what the newer chunks left over.
      take(Buffer.concat([bytes.subarray(newline + 1), ...carry]))
      carry = []
      lineEnd = newline
      while (found.length < tail && lineEnd > 0) {
        newline = bytes.lastIndexOf(0x0A, lineEnd - 1)
        if (newline === -1)
          break
        take(bytes.subarray(newline + 1, lineEnd))
        lineEnd = newline
      }
      carry = [bytes.subarray(0, lineEnd)]
    }
    // The file's first line has no newline before it.
    if (end === 0 && found.length < tail)
      take(Buffer.concat(carry))
  }
  finally {
    await handle.close()
  }

  return found.slice(0, tail).reverse()
}
