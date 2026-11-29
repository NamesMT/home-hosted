/**
 * The host's measurements, and the one place that decides a sample exists. `sampledAt === null` means
 * nothing was measured: the wire keeps zeros for older UIs, so absence is decided here.
 */

export const LOAD_ALERT_PER_CPU_DEFAULT = 2

export const HOST_ALERT_DEFAULTS = { diskUsedPercent: 90, memoryUsedPercent: 90, swapUsedPercent: 50, tempCelsius: 85 } as const

interface HostAlertThresholds {
  /** `0` disables the alert. */
  diskUsedPercentAlert?: number
  memoryUsedPercentAlert?: number
  swapUsedPercentAlert?: number
  tempCelsiusAlert?: number
}

interface HostDiskReading {
  path: string
  totalBytes: number
  freeBytes: number
  usedPercent: number
  /** Against the configured `host.diskUsedPercent` alert, per path; `null` when nothing was measured. */
  band: HostBand
}

export interface HostReadingSource extends HostAlertThresholds {
  sampledAt: number | null
  /** `false` once sampling is switched off: whatever the frame still carries is no longer current. */
  enabled?: boolean
  /** Readings this sample could not take (Windows load, a failed macOS read); each is absent. */
  unmeasured?: readonly string[]
  cpus: number
  loadAlertPerCpu?: number
  cpuUsedPercent?: number | null
  memoryUsedPercent: number
  swapUsedPercent: number
  loadAvg: number[]
  tempCelsius: number | null
  disks: Array<{ path: string, totalBytes: number, freeBytes: number, usedPercent: number }>
}

export interface HostReadings {
  sampled: boolean
  /**
   * Readings the **platform** could not take (`load` on Windows): "measured, no such number", unlike
   * `sampled: false`. `[]` when everything was taken.
   */
  unmeasured: readonly string[]
  /** Unsampled, but the panel holds a sample it is not showing (sampling off, or stale): its stamp. */
  staleSince: number | null
  cpuUsedPercent: number | null
  memoryUsedPercent: number | null
  swapUsedPercent: number | null
  load1m: number | null
  load5m: number | null
  load15m: number | null
  /** The 1-minute load per core: a count of runnable tasks, never a percentage. */
  loadPerCpu: number | null
  tempCelsius: number | null
  disks: HostDiskReading[]
  /** `null` when nothing was measured, else the band against the configured alert. */
  loadBand: HostBand
  /** The same, each against the threshold the panel **notifies** on — never a literal. */
  memoryBand: HostBand
  swapBand: HostBand
  tempBand: HostBand
}

/** `null` when there is no reading to judge. */
export type HostBand = 'ok' | 'warn' | 'danger' | null

const NOTHING_SAMPLED: HostReadings = {
  sampled: false,
  unmeasured: [],
  staleSince: null,
  cpuUsedPercent: null,
  memoryUsedPercent: null,
  swapUsedPercent: null,
  load1m: null,
  load5m: null,
  load15m: null,
  loadPerCpu: null,
  tempCelsius: null,
  disks: [],
  loadBand: null,
  memoryBand: null,
  swapBand: null,
  tempBand: null,
}

function present(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/** The host CPU share has no configurable alert, so its band is one chosen pair. */
const HOST_CPU_BAND = { warnAt: 80, dangerAt: 95 } as const

export function hostCpuBand(percent: number | null): HostBand {
  if (percent === null || !Number.isFinite(percent))
    return null
  if (percent >= HOST_CPU_BAND.dangerAt)
    return 'danger'
  if (percent >= HOST_CPU_BAND.warnAt)
    return 'warn'
  return 'ok'
}

/** A temperature dial's full scale is the alert threshold; `0` (disabled) falls back to the default. */
export function tempScale(alertAt: number | undefined): number {
  return alertAt === undefined || !Number.isFinite(alertAt) || alertAt <= 0 ? HOST_ALERT_DEFAULTS.tempCelsius : alertAt
}

/** A share of `tempScale`, `null` when nothing was measured. */
export function tempDialPercent(temp: number | null | undefined, alertAt: number | undefined): number | null {
  const value = present(temp)
  if (value === null)
    return null
  return (value / tempScale(alertAt)) * 100
}

/** `danger` *at* the threshold, where the alert fires; `0` disables the alert, so the band is `ok`. */
function thresholdBand(value: number | null, alertAt: number | undefined, fallback: number): HostBand {
  if (value === null || !Number.isFinite(value))
    return null
  // An older panel sends no threshold and alerted on the default.
  const threshold = alertAt === undefined || !Number.isFinite(alertAt) ? fallback : alertAt
  if (threshold <= 0)
    return 'ok'
  if (value >= threshold)
    return 'danger'
  if (value >= threshold * 0.7)
    return 'warn'
  return 'ok'
}

/** A missing frame is the same as an unsampled one. */
export function hostReadings(host: HostReadingSource | null | undefined): HostReadings {
  if (host === null || host === undefined)
    return NOTHING_SAMPLED
  // A frame kept after sampling was switched off is the last reading, not a current one.
  const sampled = host.sampledAt !== null && host.enabled !== false
  if (!sampled) {
    // Keep the stamp, so a surface can say "last sampled 4m ago" instead of waiting forever.
    return { ...NOTHING_SAMPLED, staleSince: host.sampledAt, disks: [] }
  }
  // A sampled zero is a reading (an idle box), unless the platform could not take it.
  const unmeasured = new Set(host.unmeasured ?? [])
  const measured = (name: string, value: number | null | undefined): number | null => unmeasured.has(name) ? null : present(value)
  const load1m = measured('load', host.loadAvg[0])
  const cpus = present(host.cpus)
  const loadPerCpu = load1m === null ? null : load1m / Math.max(1, cpus ?? 1)
  const memoryUsedPercent = measured('memory', host.memoryUsedPercent)
  const swapUsedPercent = measured('swap', host.swapUsedPercent)
  const tempCelsius = present(host.tempCelsius)
  return {
    sampled: true,
    // Only the three the wire names, so an unbanded future reading is not advertised.
    unmeasured: [...unmeasured].filter(name => ['load', 'memory', 'swap'].includes(name)),
    staleSince: null,
    cpuUsedPercent: present(host.cpuUsedPercent),
    memoryUsedPercent,
    swapUsedPercent,
    load1m,
    load5m: measured('load', host.loadAvg[1]),
    load15m: measured('load', host.loadAvg[2]),
    loadPerCpu,
    loadBand: thresholdBand(loadPerCpu, host.loadAlertPerCpu, LOAD_ALERT_PER_CPU_DEFAULT),
    memoryBand: thresholdBand(memoryUsedPercent, host.memoryUsedPercentAlert, HOST_ALERT_DEFAULTS.memoryUsedPercent),
    swapBand: thresholdBand(swapUsedPercent, host.swapUsedPercentAlert, HOST_ALERT_DEFAULTS.swapUsedPercent),
    tempBand: thresholdBand(tempCelsius, host.tempCelsiusAlert, HOST_ALERT_DEFAULTS.tempCelsius),
    tempCelsius,
    disks: host.disks.map(disk => ({
      ...disk,
      band: thresholdBand(present(disk.usedPercent), host.diskUsedPercentAlert, HOST_ALERT_DEFAULTS.diskUsedPercent),
    })),
  }
}
