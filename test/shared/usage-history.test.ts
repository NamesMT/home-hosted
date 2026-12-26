import { describe, expect, it } from 'vitest'
import { coarsenUsage, spanWidth, summarizeUsage, usageTrend } from '#src/shared/usage-history'

const MINUTE = 60_000
const FIVE = 5 * MINUTE

describe('merging spans', () => {
  it('keeps whole buckets, within the limit', () => {
    expect(spanWidth(24 * 60 * MINUTE, FIVE, 400)).toBe(FIVE)
    expect(spanWidth(168 * 60 * MINUTE, FIVE, 400)).toBe(6 * FIVE)
    // A window starting inside a bucket touches one more than its length holds.
    expect(spanWidth(400 * FIVE, FIVE, 400)).toBe(2 * FIVE)
  })

  it('averages the averages, keeps the peaks, and leaves the unmeasured out', () => {
    const points = [
      { at: 0, cpuAvg: 10, cpuMax: 20, rssMax: 5 },
      { at: FIVE, cpuAvg: 30, cpuMax: 90 },
      { at: 3 * FIVE, rssMax: 7 },
    ]
    expect(coarsenUsage(points, FIVE, 2)).toEqual({
      widthMs: 2 * FIVE,
      points: [{ at: 0, cpuAvg: 20, cpuMax: 90, rssMax: 5 }, { at: 2 * FIVE, rssMax: 7 }],
    })
    expect(coarsenUsage([], FIVE, 2)).toEqual({ widthMs: FIVE, points: [] })
  })
})

describe('what a window adds up to', () => {
  const points = [10, 20, 30, 40].map((value, index) => ({ at: index * FIVE, cpuAvg: value, cpuMax: value + 1, rssMax: value * 100 }))

  it('has the lowest, the mean and the peak', () => {
    expect(summarizeUsage(points)).toEqual({ cpu: { min: 10, avg: 25, max: 41 }, rss: { min: 1000, avg: 2500, max: 4000 } })
    expect(summarizeUsage([{ at: 0 }])).toEqual({ cpu: null, rss: null })
  })

  it('compares the first quarter with the last, once there are four readings', () => {
    expect(usageTrend(points, 'rssMax')).toEqual({ first: 1000, last: 4000 })
    expect(usageTrend(points.slice(1), 'cpuAvg')).toBeNull()
  })
})
