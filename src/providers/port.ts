import { execFile } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import process from 'node:process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

export function probePort(host: string, port: number, timeoutMs = 1500): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port })
    const done = (result: boolean): void => {
      socket.removeAllListeners()
      socket.destroy()
      resolve(result)
    }
    socket.setTimeout(timeoutMs)
    socket.once('connect', () => done(true))
    socket.once('timeout', () => done(false))
    socket.once('error', () => done(false))
  })
}

export async function isPortFree(port: number, host = '127.0.0.1', timeoutMs = 1000): Promise<boolean> {
  return !(await probePort(host, port, timeoutMs))
}

/**
 * Kills whatever holds the port, minus `exclude` (the panel's own process tree). Last resort for
 * wrappers that spawn their real server detached, out of reach of a group signal.
 */
export async function killPortHolders(port: number, exclude?: ReadonlySet<number>): Promise<number[]> {
  const pids = (await listPortHolders(port)).filter(pid => !exclude?.has(pid))
  for (const pid of pids) {
    try {
      process.kill(pid, 'SIGKILL')
    }
    catch {
    }
  }
  return pids
}

/**
 * Signal 0 asks whether the pid exists. `EPERM` means it exists but is not ours to signal, which is
 * alive: read as gone, a live nanny would get a second copy started beside it.
 */
export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  }
  catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

const LINUX_HZ = 100

export interface ProcessBirth {
  startMs: number
  /** A zombie: exited, still answering signal 0, and nobody's to signal. */
  zombie: boolean
}

/**
 * `/proc/<pid>/stat` field 22 is the start time in ticks since boot (add `btime`); field 3 is the
 * state. Fields are counted from after the last `)`, since the comm field may contain one.
 */
export function parseProcBirth(content: string, btimeSeconds: number, hz = LINUX_HZ): ProcessBirth | null {
  const close = content.lastIndexOf(')')
  if (close < 0)
    return null
  const fields = content.slice(close + 2).split(' ')
  const ticks = Number.parseInt(fields[19] ?? '', 10)
  if (!Number.isFinite(ticks) || ticks < 0)
    return null
  return { startMs: btimeSeconds * 1000 + (ticks / hz) * 1000, zombie: fields[0] === 'Z' }
}

/** One `ps -o state=,lstart=` row, e.g. `S Wed Oct  7 19:43:26 2026`; the weekday is stripped for `Date.parse`. */
export function parsePsBirth(output: string): ProcessBirth | null {
  const line = output.trim().split('\n')[0]?.trim() ?? ''
  if (line.length === 0)
    return null
  const [state = '', ...rest] = line.split(/\s+/)
  const startMs = Date.parse(rest.join(' ').replace(/^[A-Z]{3,9}\s+/i, ''))
  if (!Number.isFinite(startMs))
    return null
  return { startMs, zombie: state.startsWith('Z') }
}

const FILETIME_UNIX_OFFSET_MS = 11644473600000

/**
 * FILETIME ticks (100ns since 1601, UTC) to a Unix epoch in ms, as `ToFileTimeUtc()` returns.
 * `DateTime.Ticks` counts from 0001 instead, which would put every Windows process 1600 years ahead.
 */
export function parseFiletime(ticks: number): number | null {
  if (!Number.isFinite(ticks) || ticks <= 0)
    return null
  return ticks / 1e4 - FILETIME_UNIX_OFFSET_MS
}

/** When the pid started. `null` when the platform cannot say, which means "unknown", never "gone". */
export async function processBirth(pid: number, timeoutMs?: number): Promise<ProcessBirth | null> {
  if (!Number.isInteger(pid) || pid <= 0)
    return null

  if (process.platform === 'linux') {
    try {
      const [stat, system] = await Promise.all([
        fs.promises.readFile(`/proc/${pid}/stat`, 'utf8'),
        fs.promises.readFile('/proc/stat', 'utf8'),
      ])
      const btime = /^btime (\d+)$/m.exec(system)?.[1]
      if (btime === undefined)
        return null
      return parseProcBirth(stat, Number.parseInt(btime, 10))
    }
    catch {
      return null
    }
  }

  if (process.platform === 'win32') {
    try {
      // `ToFileTimeUtc()`, not `.Ticks` (see `parseFiletime`).
      const script = `$p = Get-CimInstance Win32_Process -Filter "ProcessId=${pid}"; if ($p) { $p.CreationDate.ToFileTimeUtc() }`
      const { stdout } = await execFileAsync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], { timeout: timeoutMs ?? 20000, windowsHide: true })
      const startMs = parseFiletime(Number.parseFloat(stdout.trim()))
      return startMs === null ? null : { startMs, zombie: false }
    }
    catch {
      return null
    }
  }

  try {
    const { stdout } = await execFileAsync('ps', ['-p', String(pid), '-o', 'state=,lstart='], { timeout: timeoutMs ?? 3000 })
    return parsePsBirth(stdout)
  }
  catch {
    return null
  }
}

export type ProcessLiveness
  = | 'live'
    | 'gone'
  /** A live pid, but born after the record was written — the OS recycled it. */
    | 'recycled'
  /** The platform would not report a birth time. */
    | 'unknown'

/**
 * A pid is not an identity: pids are recycled and a zombie still answers signal 0. A record is
 * written during its process's boot, so a pid born after `startedAt` is someone else. The check is
 * one-sided: a record is never stale for being older than its process.
 *
 * `'unknown'` is not `'gone'`: a live pid must not be dismissed because the birth time is unreadable.
 */
export async function processLiveness(
  pid: number,
  startedAt: number,
  options: { toleranceMs?: number, readBirth?: (pid: number) => Promise<ProcessBirth | null> } = {},
): Promise<ProcessLiveness> {
  if (!isProcessAlive(pid))
    return 'gone'

  const birth = await (options.readBirth ?? processBirth)(pid)
  if (birth === null)
    return 'unknown'
  if (birth.zombie)
    return 'gone'

  // Absorbs the one-second granularity of `ps -o lstart=`.
  return birth.startMs > startedAt + (options.toleranceMs ?? 2000) ? 'recycled' : 'live'
}

function signalPid(pid: number, name: NodeJS.Signals): void {
  try {
    process.kill(pid, name)
  }
  catch {
  }
}

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

/**
 * A supervisor can wait for `down` before reaping the foreground panel. Signal 0
 * still succeeds in that state. Check for a zombie once a second and before
 * escalating, keeping the common short stop cheap and avoiding WMI on Windows.
 */
export async function waitForProcessExit(pid: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  let nextCheck = Date.now() + 1000
  while (isProcessAlive(pid)) {
    const now = Date.now()
    if (process.platform !== 'win32' && (now >= nextCheck || now >= deadline)) {
      if ((await processBirth(pid))?.zombie)
        return true
      nextCheck = now + 1000
    }
    if (now >= deadline)
      return !isProcessAlive(pid)
    await delay(Math.min(200, deadline - now))
  }
  return true
}

/**
 * Asks specific pids to leave, SIGTERM first, killing only what ignores it. Which pids may be
 * touched is the caller's decision.
 */
export async function terminatePids(
  pids: number[],
  options: { graceMs?: number } = {},
): Promise<{ stopped: number[], forced: number[] }> {
  const graceMs = options.graceMs ?? 3000
  const targets = [...new Set(pids)]
  // Only what was actually there is claimed as stopped.
  const aliveBefore = targets.filter(isProcessAlive)

  for (const pid of aliveBefore) signalPid(pid, 'SIGTERM')

  const deadline = Date.now() + graceMs
  let alive = aliveBefore.filter(isProcessAlive)
  while (alive.length > 0 && Date.now() < deadline) {
    await delay(100)
    alive = alive.filter(isProcessAlive)
  }

  const stopped = aliveBefore.filter(pid => !alive.includes(pid))
  for (const pid of alive) signalPid(pid, 'SIGKILL')
  if (alive.length > 0 && graceMs > 0)
    await delay(150)

  return { stopped, forced: alive }
}

/**
 * One filtered `netstat` per family: `-p TCP` alone lists IPv4 only, and an unfiltered `-ano` is slow
 * enough to time out — which reads as "nothing holds the port".
 */
export const NETSTAT_LISTENER_ARGS: ReadonlyArray<readonly string[]> = [['-ano', '-p', 'TCP'], ['-ano', '-p', 'TCPv6']]

/** `netstat -ano` lines: `  TCP    127.0.0.1:4010    0.0.0.0:0    LISTENING    1234`; UDP rows are skipped. */
export function parseNetstatListeners(output: string, port: number): number[] {
  const pids = new Set<number>()

  for (const line of output.split(/\r?\n/)) {
    const cells = line.trim().split(/\s+/)
    if (cells.length < 5)
      continue
    if ((cells[0] ?? '').toUpperCase() !== 'TCP')
      continue
    const local = cells[1] ?? ''
    const state = cells[3] ?? ''
    const pid = Number.parseInt(cells[4] ?? '', 10)
    const localPort = Number.parseInt(local.slice(local.lastIndexOf(':') + 1), 10)
    if (state.toUpperCase() !== 'LISTENING' || localPort !== port)
      continue
    if (Number.isInteger(pid) && pid > 0 && pid !== process.pid)
      pids.add(pid)
  }

  return [...pids]
}

/**
 * The container publishing a host port. Its socket belongs to a root-owned `docker-proxy`, invisible
 * to `lsof`/`fuser`, but docker answers without privileges and names the stack.
 */
export interface DockerPortHolder {
  composeDir: string | null
  /** Lets a caller tell this entry's own stack from a stranger's. */
  project: string | null
  container: string
  port: number
}

export async function findDockerPortHolder(port: number): Promise<DockerPortHolder | null> {
  try {
    const { stdout } = await execFileAsync('docker', [
      'ps',
      '--filter',
      `publish=${port}`,
      '--format',
      '{{.Names}}\t{{.Label "com.docker.compose.project"}}\t{{.Label "com.docker.compose.project.working_dir"}}',
    ], { timeout: 3000 })
    const line = stdout.split('\n').find(entry => entry.trim().length > 0)
    if (line === undefined)
      return null
    const [container = '', project = '', composeDir = ''] = line.split('\t')
    if (container.trim().length === 0)
      return null
    return {
      container: container.trim(),
      project: project.trim().length > 0 ? project.trim() : null,
      composeDir: composeDir.trim().length > 0 ? composeDir.trim() : null,
      port,
    }
  }
  catch {
    // docker absent, not running, or not permissioned: no claim either way.
    return null
  }
}

/**
 * Stops the container publishing a host port: there is no pid this process may signal, but
 * `docker stop` frees the port and leaves the stack's other services alone.
 */
export async function releaseDockerPort(holder: DockerPortHolder, timeoutMs = 20000): Promise<boolean> {
  try {
    await execFileAsync('docker', ['stop', holder.container], { timeout: timeoutMs })
    return true
  }
  catch {
    return false
  }
}

export async function listPortHolders(port: number): Promise<number[]> {
  if (process.platform === 'win32') {
    const outputs = await Promise.all(NETSTAT_LISTENER_ARGS.map(args =>
      execFileAsync('netstat', [...args], { timeout: 10000, windowsHide: true }).then(result => result.stdout, () => '')))
    return [...new Set(outputs.flatMap(output => parseNetstatListeners(output, port)))]
  }

  try {
    const { stdout } = await execFileAsync('lsof', ['-ti', `tcp:${port}`, '-sTCP:LISTEN'], { timeout: 3000 })
    return parsePids(stdout)
  }
  catch {
  }

  try {
    const { stdout } = await execFileAsync('fuser', [`${port}/tcp`], { timeout: 3000 })
    return parsePids(stdout)
  }
  catch {
    return []
  }
}

/**
 * Pids from `lsof -ti` (one per line) or `fuser` (space-separated, leading space). This feeds a
 * SIGKILL, so 0, NaN and our own pid are dropped.
 */
export function parsePids(stdout: string): number[] {
  return [...new Set(
    stdout.split(/\s+/)
      .map(entry => Number.parseInt(entry, 10))
      .filter(pid => Number.isInteger(pid) && pid > 0 && pid !== process.pid),
  )]
}
