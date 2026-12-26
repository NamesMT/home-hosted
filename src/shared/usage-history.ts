import type { UsagePoint } from './contracts'

/** The rules of recorded usage, shared by the recorder, the CLI, the MCP tool and both UIs. */

export const USAGE_BUCKET_MS = 5 * 60_000
export const USAGE_MAX_HOURS = 168
/** A longer window merges neighbouring buckets to stay within this. */
export const USAGE_MAX_POINTS = 400

/** What one span of time adds up to. A member that was never measured is absent, never zero. */
export interface UsageTally {
  cpuSum: number
  cpuCount: number
  cpuMax?: number
  rssMax?: number
}

export function emptyTally(): UsageTally {
  return { cpuSum: 0, cpuCount: 0 }
}

export function addTally(into: UsageTally, from: UsageTally): void {
  into.cpuSum += from.cpuSum
  into.cpuCount += from.cpuCount
  if (from.cpuMax !== undefined)
    into.cpuMax = Math.max(into.cpuMax ?? from.cpuMax, from.cpuMax)
  if (from.rssMax !== undefined)
    into.rssMax = Math.max(into.rssMax ?? from.rssMax, from.rssMax)
}

export function roundPercent(value: number): number {
  return Math.round(value * 100) / 100
}

/** Tallies by start time, merged into spans of `widthMs` aligned to the epoch, oldest first. */
export function groupTallies(tallies: Iterable<readonly [number, UsageTally]>, widthMs: number): UsagePoint[] {
  const spans = new Map<number, UsageTally>()
  for (const [at, tally] of tallies) {
    const start = Math.floor(at / widthMs) * widthMs
    let span = spans.get(start)
    if (span === undefined)
      spans.set(start, span = emptyTally())
    addTally(span, tally)
  }
  return [...spans]
    .filter(([, span]) => span.cpuCount > 0 || span.rssMax !== undefined)
    .sort(([a], [b]) => a - b)
    .map(([at, { cpuSum, cpuCount, cpuMax, rssMax }]) => ({
      at,
      ...(cpuCount === 0 ? {} : { cpuAvg: roundPercent(cpuSum / cpuCount) }),
      ...(cpuMax === undefined ? {} : { cpuMax: roundPercent(cpuMax) }),
      ...(rssMax === undefined ? {} : { rssMax }),
    }))
}

/** The span width, in whole buckets, that keeps a window within `maxPoints`. */
export function spanWidth(windowMs: number, bucketMs: number, maxPoints: number): number {
  // `+ 1`: a window rarely starts on a boundary.
  return bucketMs * Math.max(1, Math.ceil((windowMs / bucketMs + 1) / maxPoints))
}

/** Points the panel answered, merged again for a shorter list. Each counts once in the average. */
export function coarsenUsage(points: UsagePoint[], bucketMs: number, maxPoints: number): { widthMs: number, points: UsagePoint[] } {
  if (points.length === 0)
    return { widthMs: bucketMs, points }
  const widthMs = spanWidth(points[points.length - 1]!.at - points[0]!.at, bucketMs, maxPoints)
  const tallies = points.map(({ at, cpuAvg, cpuMax, rssMax }) => [at, {
    cpuSum: cpuAvg ?? 0,
    cpuCount: cpuAvg === undefined ? 0 : 1,
    ...(cpuMax === undefined ? {} : { cpuMax }),
    ...(rssMax === undefined ? {} : { rssMax }),
  }] as const)
  return { widthMs, points: groupTallies(tallies, widthMs) }
}

export interface UsageRange { min: number, avg: number, max: number }

function range(values: number[], peaks: number[]): UsageRange | null {
  if (values.length === 0)
    return null
  return {
    min: Math.min(...values),
    avg: values.reduce((sum, value) => sum + value, 0) / values.length,
    max: Math.max(...peaks, ...values),
  }
}

function present(values: Array<number | undefined>): number[] {
  return values.filter((value): value is number => value !== undefined)
}

/** Lowest, mean and peak of a window: CPU from the averages and peaks, memory from each span's peak. */
export function summarizeUsage(points: UsagePoint[]): { cpu: UsageRange | null, rss: UsageRange | null } {
  const rss = present(points.map(point => point.rssMax))
  return {
    cpu: range(present(points.map(point => point.cpuAvg)), present(points.map(point => point.cpuMax))),
    rss: range(rss, rss),
  }
}

/** The mean of the first quarter of readings against the last, which is what a slow leak moves. */
export function usageTrend(points: UsagePoint[], key: 'cpuAvg' | 'rssMax'): { first: number, last: number } | null {
  const values = present(points.map(point => point[key]))
  const quarter = Math.floor(values.length / 4)
  if (quarter === 0)
    return null
  const mean = (part: number[]): number => part.reduce((sum, value) => sum + value, 0) / part.length
  return { first: mean(values.slice(0, quarter)), last: mean(values.slice(-quarter)) }
}
