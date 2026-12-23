import { formatClockIso, formatDateTimeIso } from '@shared/ui-format'

export { formatAgo, formatDateTimeIso, formatDuration, formatRatio, relativeFrom } from '@shared/ui-format'

/** `HH:MM:SS` — a log line's clock, from the shared formatter so both UIs agree. */
export function formatStamp(ts: number): string {
  return formatClockIso(ts).slice(0, 8)
}

/** The panel's one timestamp spelling: `YYYY-MM-DD HH:MM:SS`, host timezone. */
export function formatDateTime(ts: number): string {
  return formatDateTimeIso(ts)
}

/** Compact htop-style uptime: `3d04h`, `2h11m`, `07m42s`, `42s`. */
export function formatUptime(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0)
    return '—'
  const total = Math.floor(ms / 1000)
  const days = Math.floor(total / 86400)
  const hours = Math.floor((total % 86400) / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = total % 60
  if (days > 0)
    return `${days}d${String(hours).padStart(2, '0')}h`
  if (hours > 0)
    return `${hours}h${String(minutes).padStart(2, '0')}m`
  if (minutes > 0)
    return `${String(minutes).padStart(2, '0')}m${String(seconds).padStart(2, '0')}s`
  return `${seconds}s`
}

export function formatBytes(bytes: number | null): string {
  if (bytes === null || !Number.isFinite(bytes))
    return '—'
  if (bytes < 1024)
    return `${bytes} B`
  if (bytes < 1024 * 1024)
    return `${(bytes / 1024).toFixed(0)} KiB`
  if (bytes < 1024 * 1024 * 1024)
    return `${(bytes / 1024 / 1024).toFixed(1)} MiB`
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GiB`
}

export function formatMs(value: number | null): string {
  if (value === null || !Number.isFinite(value))
    return '—'
  if (value < 1000)
    return `${value.toFixed(value < 10 ? 1 : 0)}ms`
  return `${(value / 1000).toFixed(2)}s`
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

/** One unbroken stretch of a series: the `points` of its line, and of the area beneath it. */
export interface SparkSegment {
  line: string
  area: string
}

/**
 * SVG `points` geometry for a sparkline in a `width` x `height` box, split at every absent reading.
 * A `null` is a sample where nothing was measured, so it must not become a vertex: that would draw
 * an honest-looking 0%. Each vertex keeps its own sample's `x`, so a gap reads as time that passed.
 * The scale comes from the **present** values only: `Math.max(...[])` on an all-absent series is
 * `-Infinity`.
 */
export function sparkSegments(values: (number | null)[], width: number, height: number, max?: number): SparkSegment[] {
  const present = values.filter((value): value is number => value !== null && Number.isFinite(value))
  if (present.length === 0)
    return []
  const top = max !== undefined && max > 0 ? max : Math.max(...present)
  const scale = top > 0 ? top : 1
  const step = values.length > 1 ? width / (values.length - 1) : 0
  const at = (value: number, index: number): { x: number, y: number } => ({
    x: values.length > 1 ? index * step : width,
    y: height - clamp(value / scale, 0, 1) * (height - 2) - 1,
  })

  const segments: SparkSegment[] = []
  let run: Array<{ x: number, y: number }> = []
  const flush = (): void => {
    if (run.length === 0)
      return
    const line = run.map(point => `${point.x.toFixed(2)},${point.y.toFixed(2)}`).join(' ')
    // The fill stays under its own run: closing it at the box edges would paint over the gap.
    const first = run[0]!
    const last = run[run.length - 1]!
    segments.push({
      line,
      area: `${first.x.toFixed(2)},${height} ${line} ${last.x.toFixed(2)},${height}`,
    })
    run = []
  }

  values.forEach((value, index) => {
    if (value === null || !Number.isFinite(value)) {
      flush()
      return
    }
    run.push(at(value, index))
  })
  flush()
  return segments
}

const shortByteUnits = ['B', 'K', 'M', 'G', 'T'] as const

/** Bare number for a dense cell, with the unit in a separate column. */
export function briefBytes(bytes: number | null): string {
  if (bytes === null || !Number.isFinite(bytes))
    return '—'
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < shortByteUnits.length - 1) {
    value /= 1024
    unit += 1
  }
  return `${value < 10 && unit > 0 ? value.toFixed(1) : Math.round(value)}${shortByteUnits[unit]}`
}

export function pct(value: number | null, digits = 0): string {
  if (value === null || !Number.isFinite(value))
    return '—'
  return `${value.toFixed(digits)}%`
}

/** One value in a change review: a missing snapshot entry reads as "unset". */
export function formatChangeValue(value: unknown): string {
  if (value === undefined)
    return 'unset'
  return typeof value === 'string' ? value : JSON.stringify(value)
}
