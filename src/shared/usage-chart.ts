import type { ServerUsage, UsageEvent, UsagePoint } from './contracts'

/** The geometry of a usage history chart, so both UIs draw the same thing. Positions are 0–100. */

export type ChartWindow = Pick<ServerUsage, 'from' | 'to' | 'bucketMs'>

/** Where an instant sits across the window, kept inside it. */
export function xPercent(at: number, { from, to }: ChartWindow): number {
  return to <= from ? 0 : Math.min(100, Math.max(0, (at - from) / (to - from) * 100))
}

/** The next round number at or above `value`: 1, 2, 2.5 or 5 times a power of ten. */
export function niceCeiling(value: number): number {
  if (!(value > 0))
    return 1
  const power = 10 ** Math.floor(Math.log10(value))
  return [1, 2, 2.5, 5, 10].map(step => step * power).find(step => step >= value) ?? 10 * power
}

export interface ChartShape {
  /** One per unbroken run of readings, as SVG path data in a 100×100 box. */
  paths: Array<{ line: string, area: string }>
  /** A run of a single reading, which a line cannot show. */
  dots: Array<{ x: number, y: number }>
}

/** A span with no reading, or a reading with no value, breaks the line: never a drop to zero. */
export function chartShape(points: UsagePoint[], window: ChartWindow, value: (point: UsagePoint) => number | undefined, top: number): ChartShape {
  const shape: ChartShape = { paths: [], dots: [] }
  let run: Array<{ x: number, y: number }> = []
  let previous: number | null = null

  const flush = (): void => {
    if (run.length === 1) {
      shape.dots.push(run[0]!)
    }
    else if (run.length > 1) {
      const line = run.map((at, index) => `${index === 0 ? 'M' : 'L'}${at.x.toFixed(2)} ${at.y.toFixed(2)}`).join(' ')
      shape.paths.push({ line, area: `${line} L${run[run.length - 1]!.x.toFixed(2)} 100 L${run[0]!.x.toFixed(2)} 100 Z` })
    }
    run = []
  }

  for (const point of points) {
    const reading = value(point)
    if (previous !== null && point.at - previous > window.bucketMs)
      flush()
    previous = point.at
    if (reading === undefined) {
      flush()
      continue
    }
    run.push({
      x: xPercent(point.at + window.bucketMs / 2, window),
      y: 100 - Math.min(1, Math.max(0, reading / top)) * 100,
    })
  }
  flush()
  return shape
}

/** The span holding an instant: its reading, if it has one, and what happened in it. */
export function spanAt(usage: ServerUsage, time: number): { at: number, point: UsagePoint | null, events: UsageEvent[] } {
  const at = Math.floor(time / usage.bucketMs) * usage.bucketMs
  return {
    at,
    point: usage.points.find(point => point.at === at) ?? null,
    events: usage.events.filter(event => event.ts >= at && event.ts < at + usage.bucketMs),
  }
}

/** The runs that crashed or began, counted for a sentence: a deploy's restart is its `start`. */
export function usageEventCounts(events: UsageEvent[]): { crashes: number, restarts: number } {
  return {
    crashes: events.filter(event => event.type === 'crash').length,
    restarts: events.filter(event => event.type === 'start').length,
  }
}
