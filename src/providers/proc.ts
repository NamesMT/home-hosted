import type { ProcessPart, ProcessResources } from '#src/shared/contracts'
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import process from 'node:process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

interface ProcRow {
  pid: number
  ppid: number
  rssKb: number
  /** Cumulative CPU seconds, when the platform reports it (Linux, Windows). */
  cpuSeconds?: number
  /** Instantaneous/decaying CPU percent, when the platform reports it (macOS). */
  cpuPercent?: number
}

export function parsePsOutput(text: string): ProcRow[] {
  const rows: ProcRow[] = []
  for (const line of text.split('\n')) {
    const parts = line.trim().split(/\s+/)
    if (parts.length < 4)
      continue
    const [pid, ppid, rss, cpu] = parts.map(entry => Number.parseFloat(entry))
    if (pid === undefined || ppid === undefined || rss === undefined || !Number.isFinite(pid))
      continue
    rows.push({ pid, ppid, rssKb: rss, cpuPercent: Number.isFinite(cpu) ? cpu : undefined })
  }
  return rows
}

/** CSV from `Get-CimInstance ... | ConvertTo-Csv`, or wmic's `/format:csv`. */
export function parseWindowsCsv(text: string): ProcRow[] {
  const rows: ProcRow[] = []
  const lines = text.split(/\r?\n/).filter(line => line.trim().length > 0)
  const header = lines.shift()
  if (header === undefined)
    return rows

  const columns = header.split(',').map(entry => entry.replace(/"/g, '').trim().toLowerCase())
  const index = (name: string): number => columns.indexOf(name.toLowerCase())
  const pidAt = index('ProcessId')
  const ppidAt = index('ParentProcessId')
  const rssAt = index('WorkingSetSize')
  const kernelAt = index('KernelModeTime')
  const userAt = index('UserModeTime')

  for (const line of lines) {
    const cells = line.split(',').map(entry => entry.replace(/"/g, '').trim())
    const pid = Number.parseInt(cells[pidAt] ?? '', 10)
    if (!Number.isFinite(pid))
      continue

    // A missing time column must read as "unknown", never as zero CPU.
    const kernel = kernelAt >= 0 ? Number.parseInt(cells[kernelAt] ?? '', 10) : Number.NaN
    const user = userAt >= 0 ? Number.parseInt(cells[userAt] ?? '', 10) : Number.NaN
    const hasTimes = Number.isFinite(kernel) && Number.isFinite(user)

    rows.push({
      pid,
      ppid: Number.parseInt(cells[ppidAt] ?? '', 10) || 0,
      // WorkingSetSize is bytes on Windows; the sampler sums kilobytes.
      rssKb: (Number.parseInt(cells[rssAt] ?? '', 10) || 0) / 1024,
      cpuSeconds: hasTimes ? (kernel + user) / 1e7 /* 100ns units */ : undefined,
    })
  }

  return rows
}

let clockTicks: number | null = null
let pageKb: number | null = null

/** The kernel page size in kB (4 on x86, often 16 or 64 on arm64), read once. */
async function getPageKb(): Promise<number> {
  if (pageKb !== null)
    return pageKb
  try {
    const { stdout } = await execFileAsync('getconf', ['PAGESIZE'], { timeout: 2000 })
    const bytes = Number.parseInt(stdout.trim(), 10)
    pageKb = Number.isFinite(bytes) && bytes > 0 ? bytes / 1024 : 4
  }
  catch {
    pageKb = 4
  }
  return pageKb
}

/** Linux jiffies per second; `getconf` is POSIX, with the usual default behind it. */
async function getClockTicks(): Promise<number> {
  if (clockTicks !== null)
    return clockTicks
  try {
    const { stdout } = await execFileAsync('getconf', ['CLK_TCK'], { timeout: 2000 })
    const parsed = Number.parseInt(stdout.trim(), 10)
    clockTicks = Number.isFinite(parsed) && parsed > 0 ? parsed : 100
  }
  catch {
    clockTicks = 100
  }
  return clockTicks
}

/** The comm field is parenthesised and may contain spaces or parentheses: parse after the last `)`. */
function parseStat(pid: number, content: string, pageSizeKb = 4): ProcRow | null {
  const close = content.lastIndexOf(')')
  if (close < 0)
    return null
  const fields = content.slice(close + 2).split(' ')
  const ppid = Number.parseInt(fields[1] ?? '', 10)
  const utime = Number.parseInt(fields[11] ?? '', 10)
  const stime = Number.parseInt(fields[12] ?? '', 10)
  const rssPages = Number.parseInt(fields[21] ?? '', 10)

  if (!Number.isFinite(ppid) || !Number.isFinite(utime) || !Number.isFinite(stime))
    return null
  return { pid, ppid, rssKb: Number.isFinite(rssPages) ? rssPages * pageSizeKb : 0, cpuSeconds: utime + stime }
}

/** Processes read between two turns of the event loop, so a large host never stalls it. */
const SCAN_BATCH = 64

async function readLinux(): Promise<ProcRow[]> {
  const rows: ProcRow[] = []
  let names: string[] = []
  try {
    names = fs.readdirSync('/proc')
  }
  catch {
    return rows
  }

  const pageSizeKb = await getPageKb()
  let read = 0
  for (const name of names) {
    if (!/^\d+$/.test(name))
      continue
    const pid = Number.parseInt(name, 10)
    try {
      const row = parseStat(pid, fs.readFileSync(`/proc/${pid}/stat`, 'utf8'), pageSizeKb)
      if (row !== null)
        rows.push(row)
    }
    catch {
    }
    if (++read % SCAN_BATCH === 0)
      await new Promise(resolve => setImmediate(resolve))
  }

  return rows
}

async function readPosix(): Promise<ProcRow[]> {
  const { stdout } = await execFileAsync('ps', ['-Ao', 'pid=,ppid=,rss=,%cpu='], { timeout: 5000, maxBuffer: 16 * 1024 * 1024 })
  return parsePsOutput(stdout)
}

async function readWindows(): Promise<ProcRow[]> {
  const script = 'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,WorkingSetSize,KernelModeTime,UserModeTime | ConvertTo-Csv -NoTypeInformation'
  try {
    const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      timeout: 8000,
      maxBuffer: 16 * 1024 * 1024,
      windowsHide: true,
    })
    return parseWindowsCsv(stdout)
  }
  catch {
    try {
      const { stdout } = await execFileAsync('wmic', [
        'process',
        'get',
        'ProcessId,ParentProcessId,WorkingSetSize,KernelModeTime,UserModeTime',
        '/format:csv',
      ], { timeout: 8000, maxBuffer: 16 * 1024 * 1024, windowsHide: true })
      return parseWindowsCsv(stdout)
    }
    catch {
      // Neither tool is available; resource sampling degrades to "unknown".
      return []
    }
  }
}

let scans = 0

/** Test hook: how many real process-table scans have run. */
export function processScanCount(): number {
  return scans
}

function scanProcesses(): Promise<ProcRow[]> {
  scans += 1
  if (process.platform === 'linux')
    return readLinux()
  if (process.platform === 'win32')
    return readWindows()
  return readPosix()
}

interface ProcessScan { at: number, rows: ProcRow[] }
let lastScan: { at: number, scan: Promise<ProcessScan> } | null = null

/**
 * The process table. `reuseMs` lets a resource sampler accept a scan in flight or that recent, so
 * one tick does not walk `/proc` once per workspace. Anything deciding ownership passes 0.
 */
function readProcesses(now = Date.now(), reuseMs = 0): Promise<ProcessScan> {
  if (reuseMs > 0 && lastScan !== null && now - lastScan.at < reuseMs)
    return lastScan.scan
  const scan = scanProcesses().then(rows => ({ at: now, rows }))
  lastScan = { at: now, scan }
  scan.catch(() => {
    if (lastScan?.scan === scan)
      lastScan = null
  })
  return scan
}

/** Test hook: the next read scans afresh. */
export function forgetProcessScan(): void {
  lastScan = null
}

function collectTree(rootPid: number, children: Map<number, number[]>): number[] {
  const pids: number[] = []
  const stack = [rootPid]
  const seen = new Set<number>()

  while (stack.length > 0) {
    const pid = stack.pop()!
    if (seen.has(pid))
      continue
    seen.add(pid)
    pids.push(pid)
    for (const child of children.get(pid) ?? []) stack.push(child)
  }

  return pids
}

/**
 * CPU time a tree used over one interval, from per-pid cumulative counters. `previous` is the
 * whole process table of the prior scan, not just this tree.
 *
 * - A pid in both maps contributes the difference, only when `next >= previous` (pid recycling).
 * - A pid only in `next` was born inside the window, so its whole counter accrued in it.
 * - A pid only in `previous` exited; it contributes nothing, so an exit cannot turn the delta negative.
 *
 * `null` when the map has nothing usable, so a caller reports "unknown" instead of `0`.
 */
export function treeCpuUsedSeconds(
  previous: Map<number, number>,
  next: Map<number, number>,
  treePids: number[],
): number | null {
  let used = 0
  let sawAny = false
  for (const pid of treePids) {
    const current = next.get(pid)
    if (current === undefined)
      continue
    const before = previous.get(pid)
    if (before === undefined) {
      used += current
      sawAny = true
      continue
    }
    if (current >= before) {
      used += current - before
      sawAny = true
    }
  }
  return sawAny ? used : null
}

/**
 * The same walk, keeping which root each pid belongs to, so a refusal can name the server to stop.
 * Ownership means the tree: a nanny or wrapper's descendant holding the port is still the panel's.
 * A backend that cannot run answers with the roots alone. Nested roots: the ancestor keeps the pid.
 */
export async function processTreeOwners(roots: number[]): Promise<Map<number, number>> {
  const owners = new Map<number, number>()
  for (const root of roots) {
    if (!owners.has(root))
      owners.set(root, root)
  }
  if (roots.length === 0)
    return owners

  try {
    const { rows } = await readProcesses()
    const children = new Map<number, number[]>()
    for (const row of rows) {
      const siblings = children.get(row.ppid) ?? []
      siblings.push(row.pid)
      children.set(row.ppid, siblings)
    }
    for (const root of roots) {
      for (const pid of collectTree(root, children)) {
        if (!owners.has(pid))
          owners.set(pid, root)
      }
    }
  }
  catch {
    // Sampling already treats an unreadable table as "nothing to say".
  }

  return owners
}

/**
 * Samples CPU and RSS for a process and its descendants — a wrapper that spawns the real server
 * owns the tree. Backends: `/proc` on Linux, `ps` on other POSIX, Win32_Process via PowerShell
 * (wmic fallback) on Windows. When a backend cannot run, samples are null rather than wrong.
 */
export class ProcessSampler {
  /**
   * `reuseMs`: accept a process scan this recent from any sampler (0 = always scan fresh).
   * `staleBaselineMs`: a previous scan older than this is no baseline to divide by.
   */
  constructor(private readonly reuseMs = 0, private readonly staleBaselineMs = 30_000) {}

  /**
   * Cumulative CPU seconds per pid, from the whole process table of the last scan. A tree gains and
   * loses children between scans, so only a table-wide baseline makes each delta a real interval.
   */
  private previousTable: { at: number, cpuSeconds: Map<number, number> } | null = null

  /** Roots whose next sample must not be differenced (stopped, exited or restarted). */
  private readonly forgotten = new Set<number>()

  /** Each root's latest reading, answered again when the only scan available is one already used. */
  private readonly lastReadings = new Map<number, ProcessResources>()

  async sample(rootPid: number, now = Date.now()): Promise<ProcessResources | null> {
    const samples = await this.sampleMany([rootPid], now)
    return samples.get(rootPid) ?? null
  }

  async sampleMany(rootPids: number[], now = Date.now(), nannies?: ReadonlySet<number>): Promise<Map<number, ProcessResources | null>> {
    const results = new Map<number, ProcessResources | null>()
    if (rootPids.length === 0)
      return results

    let rows: ProcRow[] = []
    let scannedAt = now
    try {
      const scan = await readProcesses(now, this.reuseMs)
      rows = scan.rows
      scannedAt = scan.at
    }
    catch {
      rows = []
    }

    // The same scan this sampler already differenced: a second delta would be zero, not a reading.
    if (this.previousTable !== null && this.previousTable.at === scannedAt && rows.length > 0) {
      for (const rootPid of rootPids) {
        const last = this.lastReadings.get(rootPid)
        if (last?.nanny && !nannies?.has(rootPid)) {
          const { cpuPercent, rssBytes, processes, sampledAt } = last
          results.set(rootPid, { cpuPercent, rssBytes, processes, sampledAt })
        }
        else {
          results.set(rootPid, last ?? null)
        }
      }
      return results
    }

    const byPid = new Map(rows.map(row => [row.pid, row]))
    const children = new Map<number, number[]>()
    for (const row of rows) {
      const siblings = children.get(row.ppid) ?? []
      siblings.push(row.pid)
      children.set(row.ppid, siblings)
    }

    // One baseline for the scan, shared by every root. A baseline hours old is none: this scan only
    // re-baselines.
    const previous = this.previousTable
    const before = previous !== null && scannedAt - previous.at <= this.staleBaselineMs ? previous : null
    const elapsedSeconds = before === null ? 0 : (scannedAt - before.at) / 1000
    const ticks = process.platform === 'linux' ? await getClockTicks() : 1
    // Stored in seconds, the unit the comparison uses (Linux reports jiffies).
    const tableCpuSeconds = new Map<number, number>()
    for (const row of rows) {
      if (row.cpuSeconds !== undefined)
        tableCpuSeconds.set(row.pid, row.cpuSeconds / ticks)
    }

    // All parts use the same process table, counter baseline and elapsed time. In particular,
    // a missing CPU sample stays null and rounding the total never changes either component.
    function measure(pids: number[], wasForgotten: boolean): ProcessPart {
      let rssKb = 0
      let percentAverage: number | null = null

      for (const pid of pids) {
        const row = byPid.get(pid)
        if (!row)
          continue
        rssKb += row.rssKb
        if (row.cpuPercent !== undefined)
          percentAverage = (percentAverage ?? 0) + row.cpuPercent
      }

      const usedSeconds = before === null || wasForgotten || percentAverage !== null
        ? null
        : treeCpuUsedSeconds(before.cpuSeconds, tableCpuSeconds, pids)
      let cpuPercent: number | null = percentAverage
      if (usedSeconds !== null && elapsedSeconds > 0)
        cpuPercent = (usedSeconds / elapsedSeconds) * 100

      return {
        cpuPercent: cpuPercent === null ? null : Math.round(cpuPercent * 10) / 10,
        rssBytes: Math.round(rssKb * 1024),
        processes: pids.length,
      }
    }

    for (const rootPid of rootPids) {
      if (!byPid.has(rootPid)) {
        results.set(rootPid, null)
        continue
      }

      const wasForgotten = this.forgotten.delete(rootPid)
      const pids = collectTree(rootPid, children)
      const reading: ProcessResources = { ...measure(pids, wasForgotten), sampledAt: scannedAt }
      if (nannies?.has(rootPid)) {
        // collectTree always visits the root first, followed by every descendant.
        reading.nanny = measure([rootPid], wasForgotten)
        reading.application = measure(pids.slice(1), wasForgotten)
      }
      results.set(rootPid, reading)
    }

    this.previousTable = { at: scannedAt, cpuSeconds: tableCpuSeconds }
    if (rows.length > 0) {
      for (const pid of this.forgotten) {
        if (!byPid.has(pid))
          this.forgotten.delete(pid)
      }
    }
    for (const [pid, reading] of results) {
      if (reading !== null)
        this.lastReadings.set(pid, reading)
      else
        this.lastReadings.delete(pid)
    }
    return results
  }

  /** Marks a root's next reading as the first of a new life, so it is not differenced against a previous run. */
  forget(rootPid: number): void {
    this.lastReadings.delete(rootPid)
    this.forgotten.add(rootPid)
  }
}

/**
 * Does this process carry the supervisor's `HHOSTED_SERVER_ID`? It tells a self-restarted successor
 * apart from a stranger on the port. Linux reads `/proc`, macOS `ps -E`; Windows always answers no.
 */
export async function processCarriesServerId(pid: number, serverId: string): Promise<boolean> {
  if (serverId.length === 0)
    return false
  const needle = `HHOSTED_SERVER_ID=${serverId}`

  if (process.platform === 'linux') {
    try {
      const raw = await fs.promises.readFile(`/proc/${pid}/environ`, 'utf8')
      return raw.split('\0').includes(needle)
    }
    catch {
      return false
    }
  }

  if (process.platform === 'darwin') {
    try {
      const { stdout } = await execFileAsync('ps', ['-p', String(pid), '-E', '-ww', '-o', 'command='], { timeout: 3000 })
      // Values with spaces are unquoted in this output, so the marker is matched as a word.
      return new RegExp(`(?:^|\\s)${needle}(?:\\s|$)`).test(stdout)
    }
    catch {
      return false
    }
  }

  return false
}
