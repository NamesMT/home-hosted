import { type } from 'arktype'
import { describe, expect, it } from 'vitest'
import { settingsPatchSchema, workspaceSettingsPatchSchema } from '#src/shared/contracts'
import { msToSeconds, readSeconds, secondsToMs, secondsToMsOr, shownInSeconds } from '#src/shared/ui-format'

describe('durations shown in seconds', () => {
  it('converts both ways at the whole-second boundary', () => {
    expect(msToSeconds(60_000)).toBe(60)
    expect(msToSeconds(604_800_000)).toBe(604_800)
    expect(secondsToMs(60)).toBe(60_000)
    expect(secondsToMs(604_800)).toBe(604_800_000)
  })

  it('rounds a stray millisecond, and the round trip is what the page relies on', () => {
    // A hand-edited `1500` reads `2s`, the only lossy case: only a change writes, so opening the page is safe.
    expect(msToSeconds(1500)).toBe(2)
    for (const seconds of [1, 5, 15, 60, 300, 3600, 604_800]) {
      const ms = secondsToMs(seconds)
      expect(msToSeconds(ms), `${seconds}s must round-trip`).toBe(seconds)
    }
  })

  it('decides by the schema floor, so a sub-second field is never rounded away', () => {
    // `health.timeoutMs` starts at 100 and `health.intervalMs` at 500: a seconds box would collapse
    // the whole accepted range, so those stay in ms.
    expect(shownInSeconds(100)).toBe(false)
    expect(shownInSeconds(500)).toBe(false)
    expect(shownInSeconds(1000)).toBe(true)
    expect(shownInSeconds(5000)).toBe(true)
    expect(shownInSeconds(60_000)).toBe(true)
  })

  it('keeps zero at zero, which is a real value for cooldown and force-restart', () => {
    expect(msToSeconds(0)).toBe(0)
    expect(secondsToMs(0)).toBe(0)
  })
})

describe('a seconds box nobody filled in', () => {
  it('reports nothing decided for a blank or unreadable box', () => {
    expect(readSeconds('')).toBeNaN()
    expect(readSeconds('   ')).toBeNaN()
    expect(readSeconds('soon')).toBeNaN()
    expect(readSeconds(null)).toBeNaN()
    expect(readSeconds(undefined)).toBeNaN()
  })

  it('reads a real count, zero included', () => {
    expect(readSeconds('60')).toBe(60)
    expect(readSeconds(' 120 ')).toBe(120)
    // Zero is a setting in its own right — the throttle's off sentinel, and `lockout`'s floor.
    expect(readSeconds('0')).toBe(0)
  })

  it('keeps the stored value when the box decided nothing', () => {
    const live = 604_800_000
    expect(secondsToMsOr(readSeconds(''), live)).toBe(live)
    expect(secondsToMsOr(readSeconds('soon'), live)).toBe(live)
    expect(secondsToMsOr(null, live)).toBe(live)
    expect(secondsToMsOr(undefined, live)).toBe(live)
    expect(secondsToMsOr(Number.NaN, live)).toBe(live)
  })

  it('converts a real count, and leaves zero as zero', () => {
    expect(secondsToMsOr(readSeconds('30'), 604_800_000)).toBe(30_000)
    expect(secondsToMsOr(0, 120_000)).toBe(0)
  })

  it('produces a body the panel accepts where the coercion refused it', () => {
    expect(settingsPatchSchema({ control: { auth: { sessionTtlMs: secondsToMsOr(readSeconds(''), 604_800_000) } } }))
      .not
      .toBeInstanceOf(type.errors)
    expect(workspaceSettingsPatchSchema({ notifications: { defaults: { cooldownMs: secondsToMsOr(readSeconds(''), 120_000) } } }))
      .not
      .toBeInstanceOf(type.errors)
  })
})
