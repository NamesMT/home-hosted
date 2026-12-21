import { describe, expect, it } from 'vitest'
import { liveProcessParts, liveReadings, sumReadings } from '#src/shared/server-readings'

/** A newer UI may read an older panel that kept readings across an adopted entry's stop. */
describe('liveReadings', () => {
  const readings = { cpuPercent: 0.2, rssBytes: 64_241_664, processes: 1, sampledAt: 1000 }

  it('shows both process parts only for a running nanny with a complete split', () => {
    const part = { cpuPercent: null, rssBytes: 12, processes: 1 }
    const resources = { ...readings, nanny: part, application: part }
    expect(liveProcessParts({ status: 'running', resources })).toEqual([
      { role: 'application', ...part },
      { role: 'nanny', ...part },
    ])
    expect(liveProcessParts({ status: 'running', resources: readings })).toEqual([])
    expect(liveProcessParts({ status: 'stopped', resources })).toEqual([])
    expect(liveProcessParts({ status: 'running', resources: { ...readings, nanny: part } })).toEqual([])
  })

  it('reports the numbers of a running process', () => {
    expect(liveReadings({ status: 'running', responseMs: 2, resources: readings })).toEqual({
      responseMs: 2,
      cpuPercent: 0.2,
      rssBytes: 64_241_664,
      processes: 1,
    })
  })

  it('reports nothing for a stopped entry that still carries the numbers', () => {
    expect(liveReadings({ status: 'stopped', responseMs: 2, resources: readings })).toEqual({
      responseMs: null,
      cpuPercent: null,
      rssBytes: null,
      processes: null,
    })
  })

  it('covers every status that is not running', () => {
    for (const status of ['starting', 'stopping', 'backoff', 'crashed', 'conflict'] as const) {
      expect(liveReadings({ status, responseMs: 2, resources: readings }).responseMs, `${status} has no live probe`).toBeNull()
      expect(liveReadings({ status, responseMs: 2, resources: readings }).cpuPercent, `${status} has no live CPU`).toBeNull()
    }
  })

  it('treats a missing reading as absent rather than zero', () => {
    expect(liveReadings({ status: 'running' })).toEqual({
      responseMs: null,
      cpuPercent: null,
      rssBytes: null,
      processes: null,
    })
  })

  it('sums a reading across entries, or answers nothing when one is absent', () => {
    const running = (cpuPercent: number | null, rssBytes: number | null) => ({ status: 'running' as const, resources: { cpuPercent, rssBytes, processes: 1, sampledAt: 1 } })

    expect(sumReadings([running(12, 100), running(3, 200)], 'cpuPercent')).toBe(15)
    expect(sumReadings([running(12, 100)], 'rssBytes')).toBe(100)
    expect(sumReadings([running(12, 100), running(null, 200)], 'cpuPercent')).toBeNull()
    expect(sumReadings([running(12, 100), { status: 'running' as const }], 'rssBytes')).toBeNull()
    expect(sumReadings([{ status: 'stopped' as const, resources: { cpuPercent: 5, rssBytes: 5, processes: 1 } }], 'cpuPercent')).toBeNull()
    // Nothing to sum is a genuine zero: the surface beside it says nothing is running.
    expect(sumReadings([], 'cpuPercent')).toBe(0)
    expect(sumReadings([running(0, 0)], 'cpuPercent')).toBe(0)
  })
})
