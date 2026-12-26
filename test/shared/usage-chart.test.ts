import { describe, expect, it } from 'vitest'
import { chartShape, niceCeiling, spanAt, usageEventCounts, xPercent } from '#src/shared/usage-chart'

const window = { from: 0, to: 1000, bucketMs: 100 }

describe('the chart\'s shape', () => {
  it('breaks the line where a span has no reading, and never draws it as zero', () => {
    const points = [
      { at: 0, cpuAvg: 10 },
      { at: 100, cpuAvg: 20 },
      // No point at 200 or 300.
      { at: 400, cpuAvg: 30 },
      { at: 500, cpuAvg: 40 },
      // A point with memory only is a gap in the CPU line.
      { at: 600, rssMax: 1 },
      { at: 700, cpuAvg: 50 },
    ]
    const shape = chartShape(points, window, point => point.cpuAvg, 100)

    expect(shape.paths.map(path => path.line)).toEqual(['M5.00 90.00 L15.00 80.00', 'M45.00 70.00 L55.00 60.00'])
    // A reading alone between two gaps is still shown.
    expect(shape.dots).toEqual([{ x: 75, y: 50 }])
    expect(shape.paths[0]!.area).toBe('M5.00 90.00 L15.00 80.00 L15.00 100 L5.00 100 Z')
  })

  it('keeps every position inside the plot', () => {
    expect(xPercent(-50, window)).toBe(0)
    expect(xPercent(5000, window)).toBe(100)
    expect(xPercent(1, { from: 1, to: 1, bucketMs: 1 })).toBe(0)
    expect(chartShape([{ at: 0, cpuAvg: 250 }], window, point => point.cpuAvg, 100).dots).toEqual([{ x: 5, y: 0 }])
  })

  it('tops the scale at a round number', () => {
    expect([0, 0.3, 1, 2.2, 41, 230].map(niceCeiling)).toEqual([1, 0.5, 1, 2.5, 50, 250])
  })
})

describe('reading one instant', () => {
  const usage = { ...window, points: [{ at: 100, cpuAvg: 5 }], events: [{ ts: 150, type: 'crash' }, { ts: 205, type: 'start' }] }

  it('answers the span that holds it, its events, and nothing for a gap', () => {
    expect(spanAt(usage, 199)).toEqual({ at: 100, point: { at: 100, cpuAvg: 5 }, events: [{ ts: 150, type: 'crash' }] })
    expect(spanAt(usage, 250)).toEqual({ at: 200, point: null, events: [{ ts: 205, type: 'start' }] })
  })

  it('counts crashes and starts', () => {
    expect(usageEventCounts([...usage.events, { ts: 1, type: 'exit' }])).toEqual({ crashes: 1, restarts: 1 })
  })
})
