import type { HostConfig, HostView } from '#src/shared/contracts'
import { execFile, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

/** Swap off Linux costs a process spawn per read (sysctl / PowerShell), so a reading is reused for a minute. */
const SWAP_CACHE_MS = 60_000

let swapCache: { at: number, percent: number | null } | null = null

/** A stamp in the future (a backwards clock step) counts as stale, or the reading would stick for hours. */
export function isSwapCacheFresh(cache: { at: number } | null, now: number, ttlMs = SWAP_CACHE_MS): boolean {
  if (cache === null)
    return false
  const age = now - cache.at
  return age >= 0 && age < ttlMs
}

/** Swap usage per platform: /proc on Linux, sysctl on macOS, CIM on Windows; `null` when unreadable. */
async function swapUsedPercent(now = Date.now()): Promise<number | null> {
  if (process.platform === 'linux')
    return null // /proc/meminfo answers in memoryInfo; reaching here means it could not be read

  if (isSwapCacheFresh(swapCache, now))
    return swapCache!.percent

  const percent = await readSwapUsedPercent()
  swapCache = { at: now, percent }
  return percent
}

/** `sysctl -n vm.swapusage` as a percentage. */
export function swapPercentFromSysctl(stdout: string): number {
  const total = /total\s*=\s*([\d.]+)M/.exec(stdout)?.[1]
  const used = /used\s*=\s*([\d.]+)M/.exec(stdout)?.[1]
  const totalMb = Number.parseFloat(total ?? '0')
  const usedMb = Number.parseFloat(used ?? '0')
  // `usedPercent` takes what is free. macOS counts compressed swap, so `used` can exceed `total`.
  return usedPercent(Math.max(0, totalMb - usedMb), totalMb)
}

/** One `Win32_PageFileUsage` CSV row as a percentage; see `swapPercentFromSysctl` for the clamp. */
export function swapPercentFromPageFile(stdout: string): number {
  const line = stdout.split(/\r?\n/).slice(1).find(entry => entry.trim().length > 0)
  const cells = (line ?? '').split(',').map(entry => entry.replace(/"/g, '').trim())
  const totalMb = Number.parseFloat(cells[0] ?? '0')
  const usedMb = Number.parseFloat(cells[1] ?? '0')
  // `CurrentUsage` can exceed `AllocatedBaseSize` when the pagefile has grown since the snapshot.
  return usedPercent(Math.max(0, totalMb - usedMb), totalMb)
}

export async function readSwapUsedPercent(): Promise<number | null> {
  if (process.platform === 'darwin') {
    try {
      const { stdout } = await execFileAsync('sysctl', ['-n', 'vm.swapusage'], { timeout: 3000 })
      return swapPercentFromSysctl(stdout)
    }
    catch {
      return null
    }
  }

  if (process.platform === 'win32') {
    try {
      const script = 'Get-CimInstance Win32_PageFileUsage | Select-Object AllocatedBaseSize,CurrentUsage | ConvertTo-Csv -NoTypeInformation'
      const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { timeout: 5000, windowsHide: true })
      return swapPercentFromPageFile(stdout)
    }
    catch {
      return null
    }
  }

  return null
}

/**
 * Cumulative CPU time across every core since boot, so a percentage is the delta between two
 * snapshots, never a single read.
 */
export interface CpuTimes {
  busyMs: number
  totalMs: number
}

export function cpuTimesSnapshot(cpus = os.cpus()): CpuTimes {
  let busyMs = 0
  let totalMs = 0
  for (const cpu of cpus) {
    const times = cpu.times
    const idle = times.idle
    // `irq`/`nice` are absent on some platforms' `os.cpus()`; an absent field is zero.
    const busy = times.user + (times.nice ?? 0) + times.sys + (times.irq ?? 0)
    busyMs += busy
    totalMs += busy + idle
  }
  return { busyMs, totalMs }
}

/**
 * Share of the machine's CPU capacity in use between two snapshots, 0–100. `null` when the window
 * is empty or the counters went backwards: a fabricated 0 would read as "idle".
 */
export function cpuUsedPercent(previous: CpuTimes, next: CpuTimes): number | null {
  const totalDelta = next.totalMs - previous.totalMs
  const busyDelta = next.busyMs - previous.busyMs
  if (!(totalDelta > 0) || busyDelta < 0)
    return null
  return Math.max(0, Math.min(100, (busyDelta / totalDelta) * 100))
}

/** The last snapshot; the first call has no baseline and answers `null`. */
let previousCpuTimes: CpuTimes | null = null

/**
 * `free` against `total` as a percentage clamped into `[0, 100]`; 0 when `total` is meaningless.
 * `MemAvailable` can exceed `MemTotal`, and a negative reading would suppress the `used >= threshold` alert.
 */
export function usedPercent(free: number, total: number): number {
  if (!(total > 0))
    return 0
  return Math.max(0, Math.min(100, ((total - free) / total) * 100))
}

/**
 * Memory and swap used, as percentages; `null` for a reading this platform could not take (the caller
 * fills swap off Linux). Linux uses `MemAvailable`. On macOS `os.freemem()` counts only `free_count`, so
 * a healthy Mac would read 90%+ used: `vm_stat`'s reclaimable pages count as available there.
 */
export function memoryInfo(vmStat?: string): { memoryUsedPercent: number | null, swapUsedPercent: number | null } {
  try {
    const info = fs.readFileSync('/proc/meminfo', 'utf8')
    const read = (key: string): number => Number.parseInt(new RegExp(`^${key}:\\s+(\\d+)`, 'm').exec(info)?.[1] ?? '0', 10)

    return {
      memoryUsedPercent: usedPercent(read('MemAvailable'), read('MemTotal')),
      swapUsedPercent: usedPercent(read('SwapFree'), read('SwapTotal')),
    }
  }
  catch {
    const total = os.totalmem()
    const available = availableMemoryBytes(process.platform, os.freemem(), vmStat)
    return {
      memoryUsedPercent: available === null ? null : usedPercent(available, total),
      swapUsedPercent: null,
    }
  }
}

/** Which "available memory" reading a platform's fallback uses; split out so any runner can test it. */
export function availableMemoryBytes(platform: NodeJS.Platform, osFree: number, vmStat?: string): number | null {
  if (platform !== 'darwin')
    return osFree
  return macAvailableBytes(vmStat)
}

/**
 * What macOS counts as available: free + inactive + speculative (+ purgeable) pages. The page size
 * is not always 4096 (Apple silicon: 16384): the `vm_stat` header when present, else `getpagesize`.
 */
export function macAvailableBytes(vmStat?: string): number | null {
  try {
    const text = vmStat ?? execFileSync('vm_stat', { timeout: 3000, encoding: 'utf8' })
    const pageSize = Number.parseInt(/page size of (\d+) bytes/.exec(text)?.[1] ?? '', 10)

    const pages = (label: string): number => {
      // "Pages free:                           12345."
      const found = new RegExp(`^${label}:\\s+(\\d+)`, 'm').exec(text)?.[1]
      return Number.parseInt(found ?? '', 10)
    }

    let totalPages = 0
    let sawAny = false
    for (const label of ['Pages free', 'Pages inactive', 'Pages speculative', 'Pages purgeable']) {
      const value = pages(label)
      if (Number.isFinite(value)) {
        totalPages += value
        sawAny = true
      }
    }

    // Decided before the page size: a failed `vm_stat` must not cost a synchronous `getconf` spawn.
    if (!sawAny)
      return null

    // Without the header, ask the OS: `sysconf(_SC_PAGESIZE)` through node's own binding.
    const size = Number.isFinite(pageSize) && pageSize > 0 ? pageSize : getPageSize()
    if (!Number.isFinite(size) || size <= 0)
      return null
    return totalPages * size
  }
  catch {
    return null
  }
}

function getPageSize(): number {
  try {
    // `getconf` is POSIX and present on every macOS; it prints the same value vm_stat uses.
    return Number.parseInt(execFileSync('getconf', ['PAGESIZE'], { timeout: 3000, encoding: 'utf8' }).trim(), 10)
  }
  catch {
    return Number.NaN
  }
}

/**
 * Sensor names that report the CPU package/die temperature, best first. Other chips (`nvme`,
 * `amdgpu`, …) are disks or GPUs and must not be reported as the CPU.
 */
const CPU_SENSOR = /coretemp|k10temp|zenpower|cpu_thermal|cpu-thermal|x86_pkg_temp|soc_thermal|package/i

/** A fallback that is the machine's own thermal zone rather than a peripheral's. */
const ACPI_SENSOR = /acpitz|acpi/i

export interface TemperatureSensor {
  name: string
  celsius: number
}

/** The CPU temperature from one tier (max within it), or null when no CPU sensor is named. */
export function pickCpuTemperature(sensors: TemperatureSensor[]): number | null {
  for (const pattern of [CPU_SENSOR, ACPI_SENSOR]) {
    const tier = sensors.filter(sensor => pattern.test(sensor.name)).map(sensor => sensor.celsius)
    if (tier.length > 0)
      return Math.max(...tier)
  }
  return null
}

/**
 * Best-effort CPU temperature from Linux thermal zones / hwmon. Other platforms expose no
 * unprivileged sensor (WSL's Windows ACPI zone answers a constant 20 °C), so they report null.
 */
function cpuTemperature(): number | null {
  const sensors: TemperatureSensor[] = []

  const inspect = (file: string, name: string): void => {
    try {
      const raw = Number.parseInt(fs.readFileSync(file, 'utf8').trim(), 10)
      if (!Number.isFinite(raw))
        return
      const celsius = raw / 1000 // both interfaces report millidegrees
      if (celsius > 0 && celsius < 150)
        sensors.push({ name, celsius })
    }
    catch {
    }
  }

  try {
    for (const zone of fs.readdirSync('/sys/class/thermal')) {
      if (!zone.startsWith('thermal_zone'))
        continue
      const dir = path.join('/sys/class/thermal', zone)
      let type = ''
      try {
        type = fs.readFileSync(path.join(dir, 'type'), 'utf8').trim()
      }
      catch {
        // A zone with no `type` is unnamed, and an unnamed sensor cannot be claimed as the CPU.
      }
      inspect(path.join(dir, 'temp'), type)
    }
  }
  catch {
  }

  try {
    for (const hwmon of fs.readdirSync('/sys/class/hwmon')) {
      const dir = path.join('/sys/class/hwmon', hwmon)
      let chip = ''
      try {
        chip = fs.readFileSync(path.join(dir, 'name'), 'utf8').trim()
      }
      catch {
        // Unnamed chip: keep reading its files, they are just not attributable to the CPU.
      }
      for (const entry of fs.readdirSync(dir)) {
        if (/^temp\d+_input$/.test(entry))
          inspect(path.join(dir, entry), chip)
      }
    }
  }
  catch {
  }

  return pickCpuTemperature(sensors)
}

/** Paths whose last `statfs` has not returned — a hung network mount holds a threadpool thread. */
const pendingStatfs = new Set<string>()

const STATFS_TIMEOUT_MS = 5000

async function diskUsage(target: string, timeoutMs: number): Promise<HostView['disks'][number] | null> {
  // Never queue a second stuck call behind the first: four of them exhaust libuv's pool, which
  // stalls every async fs, crypto and DNS call in the panel.
  if (pendingStatfs.has(target))
    return null
  pendingStatfs.add(target)
  const call = fs.promises.statfs(target).finally(() => pendingStatfs.delete(target))
  let timer: ReturnType<typeof setTimeout> | undefined
  // A hung mount never resolves; drop the disk from this sample rather than stall the monitor.
  const timedOut = new Promise<null>((resolve) => {
    timer = setTimeout(resolve, timeoutMs, null)
  })
  try {
    const stats = await Promise.race([call, timedOut])
    if (stats === null) {
      call.catch(() => {})
      return null
    }
    const totalBytes = stats.blocks * stats.bsize
    const freeBytes = stats.bavail * stats.bsize
    return {
      path: target,
      totalBytes,
      freeBytes,
      usedPercent: usedPercent(freeBytes, totalBytes),
    }
  }
  catch {
    return null
  }
  finally {
    clearTimeout(timer)
  }
}

/**
 * Run the configured temperature command and parse one number out of its stdout — the escape
 * hatch for a machine with no sensor (WSL2). Anything implausible answers null, never a guess.
 */
export async function temperatureFromCommand(command: string, timeoutMs: number): Promise<number | null> {
  const trimmed = command.trim()
  if (trimmed.length === 0)
    return null
  try {
    // Through a shell: the person's own config line, which may be a pipeline. `windowsHide` keeps a
    // console from flashing on a desktop.
    const { stdout } = await execFileAsync(trimmed, { timeout: timeoutMs, windowsHide: true, maxBuffer: 64 * 1024, shell: true })
    return parseTemperature(stdout)
  }
  catch {
    return null
  }
}

/** The first plausible °C reading in a command's output, or null. */
export function parseTemperature(output: string): number | null {
  // A helper may print a label before the number (`Tctl: 63.9`), so take the first match anywhere.
  const match = /-?\d+(?:\.\d+)?/.exec(output)
  if (match === null)
    return null
  const celsius = Number.parseFloat(match[0])
  if (!Number.isFinite(celsius) || celsius <= 0 || celsius >= 150)
    return null
  return celsius
}

/** The configured command when there is one (it overrides the built-in probe), else the probe. */
export async function readTemperature(config: HostConfig): Promise<number | null> {
  if (config.tempCommand.trim().length > 0)
    return temperatureFromCommand(config.tempCommand, config.tempCommandTimeoutMs)
  return cpuTemperature()
}

/** One threshold breach: `kind` names what crossed (one per disk path), `message` says by how much. */
export interface HostBreach {
  kind: string
  message: string
}

/** The disks at or past the configured threshold; `0` switches the alert off. */
export function diskBreaches(config: Pick<HostConfig, 'diskUsedPercent'>, disks: HostView['disks']): HostBreach[] {
  return disks
    .filter(disk => config.diskUsedPercent > 0 && disk.usedPercent >= config.diskUsedPercent)
    .map(disk => ({ kind: `disk:${disk.path}`, message: `disk ${disk.path} is ${disk.usedPercent.toFixed(1)}% full` }))
}

/** One reading per configured path, in order; `null` where the filesystem could not be read in time. */
export async function sampleDisks(paths: readonly string[], resolvePath: (target: string) => string, timeoutMs = STATFS_TIMEOUT_MS): Promise<Array<HostView['disks'][number] | null>> {
  return await Promise.all(paths.map(entry => diskUsage(resolvePath(entry), timeoutMs)))
}

/** The thresholds a sampled frame crosses. A reading the frame marks unmeasured crosses nothing. */
export function hostBreaches(config: HostConfig, view: HostView): HostBreach[] {
  const unmeasured = new Set(view.unmeasured ?? [])
  const breaches: HostBreach[] = diskBreaches(config, view.disks)
  if (!unmeasured.has('memory') && config.memoryUsedPercent > 0 && view.memoryUsedPercent >= config.memoryUsedPercent)
    breaches.push({ kind: 'memory', message: `memory is ${view.memoryUsedPercent.toFixed(1)}% used` })
  if (!unmeasured.has('swap') && config.swapUsedPercent > 0 && view.swapUsedPercent >= config.swapUsedPercent)
    breaches.push({ kind: 'swap', message: `swap is ${view.swapUsedPercent.toFixed(1)}% used` })
  const loadPerCpu = Number(view.loadAvg[0] ?? 0) / view.cpus
  if (!unmeasured.has('load') && config.loadPerCpu > 0 && loadPerCpu >= config.loadPerCpu)
    breaches.push({ kind: 'load', message: `load ${loadPerCpu.toFixed(2)}/cpu exceeds ${config.loadPerCpu}` })
  if (view.tempCelsius !== null && config.tempCelsius > 0 && view.tempCelsius >= config.tempCelsius)
    breaches.push({ kind: 'temp', message: `cpu temperature is ${view.tempCelsius.toFixed(0)}°C` })
  return breaches
}

/** Samples the machine itself: a full disk, exhausted memory or runaway load, which no port probe sees. */
export async function sampleHost(config: HostConfig, resolvePath: (target: string) => string, statfsTimeoutMs = STATFS_TIMEOUT_MS): Promise<HostView> {
  const cpus = os.cpus().length || 1
  const loadAvg = os.loadavg()
  // Read asynchronously: the parser's synchronous fallback would block the frame path.
  const vmStat = process.platform === 'darwin'
    ? await execFileAsync('vm_stat', [], { timeout: 3000 }).then(result => result.stdout, () => '')
    : undefined
  const memory = memoryInfo(vmStat)
  // Taken at the start, so the window covers the whole sample.
  const cpuTimes = cpuTimesSnapshot()
  const cpuUsedPercentNow = previousCpuTimes === null ? null : cpuUsedPercent(previousCpuTimes, cpuTimes)
  previousCpuTimes = cpuTimes
  if (memory.swapUsedPercent === null)
    memory.swapUsedPercent = await swapUsedPercent()
  const tempCelsius = await readTemperature(config)

  const disks = (await sampleDisks(config.diskPaths, resolvePath, statfsTimeoutMs)).filter(
    (disk): disk is HostView['disks'][number] => disk !== null,
  )

  // An unmeasured reading keeps a wire value of `0` for older UIs; `hostReadings` and the scrape read it as absent.
  const unmeasured: Array<'load' | 'memory' | 'swap'> = []
  // `os.loadavg()` is always zero on Windows: not an idle box, no reading at all.
  if (process.platform === 'win32') {
    loadAvg.fill(0)
    unmeasured.push('load')
  }
  if (memory.memoryUsedPercent === null)
    unmeasured.push('memory')
  if (memory.swapUsedPercent === null)
    unmeasured.push('swap')

  const view: HostView = {
    enabled: config.enabled,
    cpus,
    loadAvg: [...loadAvg],
    cpuUsedPercent: cpuUsedPercentNow,
    uptimeMs: os.uptime() * 1000,
    memoryUsedPercent: memory.memoryUsedPercent ?? 0,
    swapUsedPercent: memory.swapUsedPercent ?? 0,
    tempCelsius,
    disks,
    alerts: [],
    sampledAt: Date.now(),
    ...(unmeasured.length > 0 ? { unmeasured } : {}),
    // The thresholds a surface bands against, so UI and notification agree.
    loadAlertPerCpu: config.loadPerCpu,
    memoryUsedPercentAlert: config.memoryUsedPercent,
    swapUsedPercentAlert: config.swapUsedPercent,
    tempCelsiusAlert: config.tempCelsius,
    diskUsedPercentAlert: config.diskUsedPercent,
  }
  view.alerts = hostBreaches(config, view).map(breach => breach.message)
  return view
}

export function emptyHostView(config: HostConfig): HostView {
  return {
    enabled: config.enabled,
    cpus: os.cpus().length || 1,
    loadAvg: [0, 0, 0],
    cpuUsedPercent: null,
    uptimeMs: os.uptime() * 1000,
    memoryUsedPercent: 0,
    swapUsedPercent: 0,
    tempCelsius: null,
    disks: [],
    alerts: [],
    sampledAt: null,
    loadAlertPerCpu: config.loadPerCpu,
    memoryUsedPercentAlert: config.memoryUsedPercent,
    swapUsedPercentAlert: config.swapUsedPercent,
    tempCelsiusAlert: config.tempCelsius,
    diskUsedPercentAlert: config.diskUsedPercent,
  }
}
