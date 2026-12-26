import type { ServerUsage } from '#src/shared/contracts'
import type { UsageTally } from '#src/shared/usage-history'
import fs from 'node:fs'
import path from 'node:path'
import { writeFileAtomic } from '#src/helpers/atomic'
import { ensureStateDir } from '#src/helpers/paths'
import { isRecord } from '#src/shared/shape'
import { addTally, emptyTally, groupTallies, roundPercent, spanWidth, USAGE_BUCKET_MS, USAGE_MAX_POINTS } from '#src/shared/usage-history'

const DAY_MS = 86_400_000
const RETENTION_MS = 7 * DAY_MS
const SAVE_MS = 60_000
const DAY_FILE = /^\d{4}-\d{2}-\d{2}\.jsonl$/

const dayOf = (at: number): string => new Date(at).toISOString().slice(0, 10)
const bucketOf = (at: number): number => Math.floor(at / USAGE_BUCKET_MS) * USAGE_BUCKET_MS

/** One server in a written bucket: `cpu` is the average of `n` samples, `max` their peak. */
function stored({ cpuSum, cpuCount, cpuMax, rssMax }: UsageTally): Record<string, number> {
  return {
    ...(cpuCount === 0 ? {} : { cpu: roundPercent(cpuSum / cpuCount), n: cpuCount, max: roundPercent(cpuMax!) }),
    ...(rssMax === undefined ? {} : { rss: rssMax }),
  }
}

const bucketRecord = (servers: Map<string, UsageTally>): { servers: Record<string, unknown> } => ({ servers: Object.fromEntries([...servers].map(([id, tally]) => [id, stored(tally)])) })

/** A stored line without the servers not in `kept`, or `''` when nothing is left. */
function withoutOthers(line: string, kept: ReadonlySet<string>): string {
  let record: unknown
  try {
    record = JSON.parse(line)
  }
  catch {
    return ''
  }
  if (!isRecord(record))
    return ''
  if (!isRecord(record.servers))
    return typeof record.forget === 'string' && kept.has(record.forget) ? line : ''
  const servers = Object.entries(record.servers)
  const own = servers.filter(([id]) => kept.has(id))
  return own.length === 0 ? '' : own.length === servers.length ? line : JSON.stringify({ ...record, servers: Object.fromEntries(own) })
}

function tallyOf(entry: Record<string, unknown>): UsageTally {
  const { cpu, n, max, rss } = entry
  const tally = emptyTally()
  if (typeof cpu === 'number' && typeof n === 'number' && typeof max === 'number' && n > 0)
    Object.assign(tally, { cpuSum: cpu * n, cpuCount: n, cpuMax: max })
  if (typeof rss === 'number')
    tally.rssMax = rss
  return tally
}

/**
 * One workspace's CPU and memory history: the samples the supervisor already takes, folded into
 * 5-minute buckets and appended to `<dir>/<UTC date>.jsonl`, one line per bucket. Best effort: a
 * write or line that fails is dropped, never thrown.
 */
export class UsageRecorder {
  private open: { at: number, servers: Map<string, UsageTally> } | null = null
  private prunedDay = ''
  private disposed = false
  /** The file may end mid-line: a killed run, or a write that failed. */
  private breakLine = true

  private savedAt = 0

  constructor(private readonly dir: string, private readonly now: () => number = Date.now) {
    this.prune(this.now())
    this.recover()
  }

  /** Folds one fresh sample. A reading that was not measured is left out, never counted as zero. */
  record(serverId: string, reading: { cpuPercent: number | null, rssBytes: number | null }, at = this.now()): void {
    const { cpuPercent, rssBytes } = reading
    if (this.disposed || (cpuPercent === null && rssBytes === null))
      return
    const start = bucketOf(at)
    if (this.open !== null && this.open.at !== start)
      this.close()
    this.open ??= { at: start, servers: new Map() }
    let tally = this.open.servers.get(serverId)
    if (tally === undefined)
      this.open.servers.set(serverId, tally = emptyTally())
    addTally(tally, {
      ...(cpuPercent === null ? { cpuSum: 0, cpuCount: 0 } : { cpuSum: cpuPercent, cpuCount: 1, cpuMax: cpuPercent }),
      ...(rssBytes === null ? {} : { rssMax: rssBytes }),
    })
  }

  /**
   * Writes the open bucket once its span has passed, and drops expired files on a new day. Until then a
   * copy is saved each minute, so a killed panel loses no more than that.
   */
  tick(now = this.now()): void {
    if (this.open !== null && now >= this.open.at + USAGE_BUCKET_MS)
      this.close()
    else if (this.open !== null && Math.abs(now - this.savedAt) >= SAVE_MS)
      this.saveOpen(this.open, now)
    if (dayOf(now) !== this.prunedDay)
      this.prune(now)
  }

  /** Ends a removed server's history for readers, so a re-added id starts empty. Nothing is rewritten. */
  forget(serverId: string): void {
    this.open?.servers.delete(serverId)
    this.dropSaved()
    this.savedAt = 0
    // Only where something was written: a removal must not create the directory.
    if (!this.disposed && fs.existsSync(this.dir))
      this.append(this.now(), { forget: serverId })
  }

  /** Drops what is stored of servers that no longer exist: one removed while the panel was down told nobody. */
  keepOnly(serverIds: ReadonlySet<string>): void {
    for (const name of this.dayFiles()) {
      const file = path.join(this.dir, name)
      try {
        const before = fs.readFileSync(file, 'utf8')
        const after = before.split('\n').map(line => withoutOthers(line, serverIds)).filter(line => line !== '').join('\n')
        if (after !== before.trim())
          writeFileAtomic(file, after === '' ? '' : `${after}\n`, { mode: 0o600 })
      }
      catch {
        // Left as it is; the file ages out by itself.
      }
    }
  }

  /** The recorded window, neighbouring buckets merged when it would be too long to draw. */
  async history(serverId: string, hours: number): Promise<Pick<ServerUsage, 'bucketMs' | 'from' | 'to' | 'points'>> {
    const to = this.now()
    const from = to - hours * 3_600_000
    const bucketMs = spanWidth(to - from, USAGE_BUCKET_MS, USAGE_MAX_POINTS)
    return { bucketMs, from, to, points: groupTallies(await this.tallies(serverId, from, to), bucketMs) }
  }

  /** Writes the open bucket; nothing is recorded afterwards. */
  dispose(): void {
    this.close()
    this.disposed = true
  }

  private async tallies(serverId: string, from: number, to: number): Promise<Array<[number, UsageTally]>> {
    // Copied before the reads, so a bucket that closes meanwhile is not lost between file and memory.
    const openAt = this.open?.at
    const openTally = this.open?.servers.get(serverId)
    const pending: Array<[number, UsageTally]> = openAt === undefined || openTally === undefined ? [] : [[openAt, { ...openTally }]]

    const found: Array<[number, UsageTally]> = []
    const inWindow = (at: number): boolean => at + USAGE_BUCKET_MS > from && at <= to
    const needle = JSON.stringify(serverId)
    for (let day = Math.floor(bucketOf(from) / DAY_MS); day <= Math.floor(to / DAY_MS); day += 1) {
      let text: string
      try {
        text = await fs.promises.readFile(path.join(this.dir, `${dayOf(day * DAY_MS)}.jsonl`), 'utf8')
      }
      catch {
        continue
      }
      for (const line of text.split('\n')) {
        // Most lines of another server's history need no parse.
        if (!line.includes(needle))
          continue
        let record: unknown
        try {
          record = JSON.parse(line)
        }
        catch {
          continue
        }
        if (!isRecord(record) || typeof record.at !== 'number')
          continue
        // A removal ends everything written before it.
        if (record.forget === serverId)
          found.length = 0
        const entry = isRecord(record.servers) && Object.hasOwn(record.servers, serverId) ? record.servers[serverId] : undefined
        if (isRecord(entry) && inWindow(record.at))
          found.push([record.at, tallyOf(entry)])
      }
    }
    return [...found, ...pending.filter(([at]) => inWindow(at))]
  }

  private close(): void {
    const open = this.open
    this.open = null
    if (open === null)
      return
    if (open.servers.size > 0)
      this.append(open.at, bucketRecord(open.servers))
    this.dropSaved()
  }

  private get openFile(): string {
    return path.join(this.dir, 'open.json')
  }

  private dropSaved(): void {
    try {
      fs.rmSync(this.openFile, { force: true })
    }
    catch {
      // Not a folder that can be written; nothing was saved in it.
    }
  }

  private saveOpen(open: { at: number, servers: Map<string, UsageTally> }, now: number): void {
    this.savedAt = now
    try {
      ensureStateDir(this.dir)
      writeFileAtomic(this.openFile, JSON.stringify({ at: open.at, ...bucketRecord(open.servers) }), { mode: 0o600 })
    }
    catch {
      // The next minute tries again.
    }
  }

  /** Takes over the bucket a killed panel left open. A bucket stored twice reads the same: averages and peaks. */
  private recover(): void {
    try {
      const { at, ...record } = JSON.parse(fs.readFileSync(this.openFile, 'utf8')) as { at: number, servers?: unknown }
      if (typeof at === 'number' && isRecord(record.servers) && at >= this.now() - RETENTION_MS && at <= this.now())
        this.append(at, record)
    }
    catch {
      // None, or not readable.
    }
    this.dropSaved()
  }

  private dayFiles(): string[] {
    try {
      return fs.readdirSync(this.dir).filter(name => DAY_FILE.test(name))
    }
    catch {
      return []
    }
  }

  private append(at: number, record: Record<string, unknown>): void {
    try {
      ensureStateDir(this.dir)
      const line = `${this.breakLine ? '\n' : ''}${JSON.stringify({ at, ...record })}\n`
      fs.appendFileSync(path.join(this.dir, `${dayOf(at)}.jsonl`), line, { mode: 0o600 })
      this.breakLine = false
    }
    catch {
      this.breakLine = true
    }
  }

  private prune(now: number): void {
    this.prunedDay = dayOf(now)
    // The day seven days ago still holds buckets inside the longest window.
    const oldest = dayOf(now - RETENTION_MS)
    for (const name of this.dayFiles()) {
      if (name.slice(0, 10) < oldest)
        fs.rmSync(path.join(this.dir, name), { force: true })
    }
  }
}
