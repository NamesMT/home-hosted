import type { ScheduledEntry } from '#src/services/scheduler'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { logger } from '#src/helpers/logger'
import { JobScheduler } from '#src/services/scheduler'

/** Every date is a local new Date(...), the wall clock the parser reads, so this holds in any timezone. */

function local(year: number, month: number, day: number, hour: number, minute: number, second = 0): number {
  return new Date(year, month - 1, day, hour, minute, second, 0).getTime()
}

interface Harness {
  scheduler: JobScheduler
  runs: Array<{ id: string, occurrence: number }>
  overlaps: Array<{ id: string, occurrence: number }>
  stateChanges: () => number
  running: Set<string>
  lastRuns: Map<string, number>
  /** Resolve the promise each run returns, so an overlap can be created deterministically. */
  release: Map<string, (exitCode: number | null) => void>
  holdRuns: boolean
}

function makeScheduler(entries: ScheduledEntry[]): Harness {
  const runs: Array<{ id: string, occurrence: number }> = []
  const overlaps: Array<{ id: string, occurrence: number }> = []
  const running = new Set<string>()
  const lastRuns = new Map<string, number>()
  const release = new Map<string, (exitCode: number | null) => void>()
  let stateChanges = 0
  const harness: Harness = {
    scheduler: undefined as unknown as JobScheduler,
    runs,
    overlaps,
    stateChanges: () => stateChanges,
    running,
    lastRuns,
    release,
    holdRuns: false,
  }

  harness.scheduler = new JobScheduler({
    servers: () => entries,
    isRunning: id => running.has(id),
    run: (id, occurrence) => {
      runs.push({ id, occurrence })
      running.add(id)
      const finish = (): void => {
        running.delete(id)
      }
      if (!harness.holdRuns) {
        finish()
        return Promise.resolve({ exitCode: 0 })
      }
      return new Promise((resolve) => {
        release.set(id, (exitCode) => {
          finish()
          resolve({ exitCode })
        })
      })
    },
    noteOverlap: (id, occurrence) => {
      overlaps.push({ id, occurrence })
    },
    lastRunAt: id => lastRuns.get(id) ?? null,
    onStateChange: () => {
      stateChanges += 1
    },
  })
  return harness
}

function job(overrides: Partial<ScheduledEntry> = {}): ScheduledEntry {
  return { id: 'nightly', schedule: '0 3 * * *', enabled: true, ...overrides }
}

/** reportOnce promises "once, not every tick", so only counting the real logger.warn calls checks it. */
function warnSpy(): string[] {
  const lines: string[] = []
  vi.spyOn(logger, 'warn').mockImplementation((...args: unknown[]) => {
    lines.push(args.map(String).join(' '))
  })
  return lines
}

afterEach(() => {
  vi.useRealTimers()
})

describe('one run per occurrence', () => {
  it('starts the run at its minute, and not again on a later tick of the same minute', async () => {
    const harness = makeScheduler([job()])
    harness.scheduler.tick(local(2026, 3, 10, 3, 0, 0))
    expect(harness.runs).toHaveLength(1)
    expect(harness.runs[0]!.occurrence).toBe(local(2026, 3, 10, 3, 0, 0))

    for (const second of [1, 2, 30, 59])
      harness.scheduler.tick(local(2026, 3, 10, 3, 0, second))
    expect(harness.runs).toHaveLength(1)
  })

  it('still starts exactly one run when the tick is late, or the loop was busy', async () => {
    const harness = makeScheduler([job()])
    harness.scheduler.tick(local(2026, 3, 10, 3, 7))
    expect(harness.runs).toHaveLength(1)
    expect(harness.runs[0]!.occurrence).toBe(local(2026, 3, 10, 3, 0, 0))
  })

  it('does nothing before the next occurrence once the previous one is covered', async () => {
    const harness = makeScheduler([job()])
    harness.lastRuns.set('nightly', local(2026, 3, 9, 3, 0, 5))
    harness.scheduler.tick(local(2026, 3, 10, 2, 59))
    expect(harness.runs).toHaveLength(0)
    harness.scheduler.tick(local(2026, 3, 10, 3, 0))
    expect(harness.runs).toHaveLength(1)
  })

  it('runs once at each occurrence, not on the ticks between them', async () => {
    const harness = makeScheduler([job({ schedule: '*/15 * * * *' })])
    harness.scheduler.tick(local(2026, 3, 10, 9, 0))
    harness.scheduler.tick(local(2026, 3, 10, 9, 1))
    harness.scheduler.tick(local(2026, 3, 10, 9, 14))
    expect(harness.runs).toHaveLength(1)
    harness.scheduler.tick(local(2026, 3, 10, 9, 15))
    expect(harness.runs).toHaveLength(2)
    expect(harness.runs[1]!.occurrence).toBe(local(2026, 3, 10, 9, 15))
  })

  it('runs every job it is given', async () => {
    const harness = makeScheduler([job({ id: 'a' }), job({ id: 'b' })])
    harness.scheduler.tick(local(2026, 3, 10, 3, 0))
    expect(harness.runs.map(run => run.id).sort()).toEqual(['a', 'b'])
  })

  it('never runs an entry that carries no schedule', async () => {
    const harness = makeScheduler([{ id: 'schedless', enabled: true } as never])
    harness.scheduler.tick(local(2026, 3, 10, 3, 0))
    expect(harness.runs).toEqual([])
  })

  it('skips a disabled job, and reports nothing for a broken expression', async () => {
    const harness = makeScheduler([job({ enabled: false }), job({ id: 'broken', schedule: '0 3 * * nope' })])
    harness.scheduler.tick(local(2026, 3, 10, 3, 0))
    expect(harness.runs).toHaveLength(0)
  })

  it('drops the clock of an entry that stopped being a job, so a re-add starts fresh', async () => {
    const entries: ScheduledEntry[] = [job()]
    const harness = makeScheduler(entries)
    harness.scheduler.tick(local(2026, 3, 10, 3, 0))
    expect(harness.runs).toHaveLength(1)

    entries.splice(0, 1)
    harness.scheduler.tick(local(2026, 3, 10, 3, 0, 10))
    expect(harness.scheduler.clock('nightly')).toBeUndefined()
  })
})

describe('an overlapping run is skipped, and recorded', () => {
  it('does not queue a second run behind one still going', async () => {
    const harness = makeScheduler([job({ schedule: '*/5 * * * *' })])
    harness.holdRuns = true
    harness.scheduler.tick(local(2026, 3, 10, 9, 0))
    expect(harness.runs).toHaveLength(1)

    harness.scheduler.tick(local(2026, 3, 10, 9, 5))
    expect(harness.runs).toHaveLength(1)
    expect(harness.overlaps).toEqual([{ id: 'nightly', occurrence: local(2026, 3, 10, 9, 5) }])
    expect(harness.scheduler.clock('nightly')?.lastOverlapAt).toBe(local(2026, 3, 10, 9, 5))

    harness.release.get('nightly')?.(0)
    await Promise.resolve()
    harness.scheduler.tick(local(2026, 3, 10, 9, 10))
    expect(harness.runs).toHaveLength(2)
  })

  it('records the skip once per occurrence, not on every tick of that minute', async () => {
    const harness = makeScheduler([job({ schedule: '*/5 * * * *' })])
    harness.holdRuns = true
    harness.scheduler.tick(local(2026, 3, 10, 9, 0))
    harness.scheduler.tick(local(2026, 3, 10, 9, 5))
    expect(harness.overlaps).toHaveLength(1)
    harness.scheduler.tick(local(2026, 3, 10, 9, 5, 1))
    harness.scheduler.tick(local(2026, 3, 10, 9, 5, 30))
    expect(harness.overlaps).toHaveLength(1)
  })
})

describe('a missed occurrence runs once, at boot', () => {
  it('runs an occurrence the panel was down for', async () => {
    const harness = makeScheduler([job()])
    harness.scheduler.tick(local(2026, 3, 10, 11, 0))
    expect(harness.runs).toHaveLength(1)
    expect(harness.runs[0]!.occurrence).toBe(local(2026, 3, 10, 3, 0, 0))
  })

  it('does not run a job that was declared after the panel started', async () => {
    const entries: ScheduledEntry[] = []
    const harness = makeScheduler(entries)
    harness.scheduler.tick(local(2026, 3, 10, 9, 44))
    expect(harness.runs).toHaveLength(0)

    entries.push(job({ id: 'brand-new' }))
    harness.scheduler.tick(local(2026, 3, 10, 9, 44, 1))
    expect(harness.runs, 'a job born mid-morning must not make up a 03:00 it never saw').toHaveLength(0)

    harness.scheduler.tick(local(2026, 3, 10, 9, 45))
    harness.scheduler.tick(local(2026, 3, 10, 11, 0))
    expect(harness.runs).toHaveLength(0)

    harness.scheduler.tick(local(2026, 3, 11, 3, 0))
    expect(harness.runs).toHaveLength(1)
    expect(harness.runs[0]!.occurrence).toBe(local(2026, 3, 11, 3, 0, 0))
  })

  it('still catches up a job that was already there when the panel started', async () => {
    const harness = makeScheduler([job()])
    harness.scheduler.tick(local(2026, 3, 10, 11, 0))
    expect(harness.runs).toHaveLength(1)
    expect(harness.runs[0]!.occurrence).toBe(local(2026, 3, 10, 3, 0, 0))
  })

  it('reports an un-runnable schedule once, not on every tick', async () => {
    const warns = warnSpy()
    const harness = makeScheduler([job({ schedule: '0 0 31 4 *' })])
    for (let second = 0; second < 60; second++)
      harness.scheduler.tick(local(2026, 3, 10, 11, 0, second))

    expect(harness.runs).toHaveLength(0)
    expect(warns.filter(line => line.includes('31 April')), 'one line for a standing problem').toHaveLength(1)
  })

  it('reports a schedule that is fixed and then broken again', async () => {
    const warns = warnSpy()
    const entries: ScheduledEntry[] = [job({ schedule: '0 0 31 4 *' })]
    const harness = makeScheduler(entries)
    harness.scheduler.tick(local(2026, 3, 10, 11, 0))
    expect(warns.filter(line => line.includes('31 April'))).toHaveLength(1)

    entries[0] = job({ schedule: '0 3 * * *' })
    harness.scheduler.tick(local(2026, 3, 10, 11, 0, 1))

    entries[0] = job({ schedule: '0 0 31 4 *' })
    harness.scheduler.tick(local(2026, 3, 10, 11, 0, 2))
    expect(warns.filter(line => line.includes('31 April')), 'a new problem is worth saying').toHaveLength(2)
  })

  it('does not run an occurrence the durable history already covers', async () => {
    const harness = makeScheduler([job()])
    harness.lastRuns.set('nightly', local(2026, 3, 10, 3, 0, 20))
    harness.scheduler.tick(local(2026, 3, 10, 3, 30))
    expect(harness.runs).toHaveLength(0)
    harness.scheduler.tick(local(2026, 3, 10, 3, 31))
    expect(harness.runs).toHaveLength(0)
  })

  it('replays one occurrence, not one per missed day', async () => {
    const harness = makeScheduler([job()])
    harness.lastRuns.set('nightly', local(2026, 3, 3, 3, 0, 5))
    harness.scheduler.tick(local(2026, 3, 10, 11, 0))
    expect(harness.runs).toHaveLength(1)
    expect(harness.runs[0]!.occurrence).toBe(local(2026, 3, 10, 3, 0, 0))
    harness.scheduler.tick(local(2026, 3, 10, 11, 0, 1))
    expect(harness.runs).toHaveLength(1)
  })

  it('does not treat a run that finished after the occurrence as still owed', async () => {
    const harness = makeScheduler([job()])
    harness.lastRuns.set('nightly', local(2026, 3, 10, 3, 0, 2))
    harness.scheduler.tick(local(2026, 3, 10, 3, 40))
    expect(harness.runs).toHaveLength(0)
  })
})

describe('nextRunAt', () => {
  it('reports the next occurrence from the host clock', () => {
    const harness = makeScheduler([job()])
    expect(harness.scheduler.nextRunAt('0 3 * * *', local(2026, 3, 10, 2, 0))).toBe(local(2026, 3, 10, 3, 0, 0))
    expect(harness.scheduler.nextRunAt('0 3 * * *', local(2026, 3, 10, 3, 1))).toBe(local(2026, 3, 11, 3, 0, 0))
  })

  it('answers null for no schedule, a broken one, and a day that never occurs', () => {
    const harness = makeScheduler([])
    expect(harness.scheduler.nextRunAt(undefined)).toBeNull()
    expect(harness.scheduler.nextRunAt('0 3 * * nope')).toBeNull()
    expect(harness.scheduler.nextRunAt('0 0 31 4 *')).toBeNull()
  })
})

describe('dueNow', () => {
  it('answers the pure question, with no ticking involved', () => {
    const harness = makeScheduler([])
    expect(harness.scheduler.dueNow('0 3 * * *', local(2026, 3, 10, 3, 0))).toBe(true)
    expect(harness.scheduler.dueNow('0 3 * * *', local(2026, 3, 10, 3, 1))).toBe(false)
  })
})

describe('dispose', () => {
  it('stops ticking, so a torn-down panel starts nothing', () => {
    const harness = makeScheduler([job()])
    harness.scheduler.dispose()
    harness.scheduler.tick(local(2026, 3, 10, 3, 0))
    expect(harness.runs).toHaveLength(0)
  })
})

/** TZ is set here, not inherited: in UTC there is no fold, so the test would pass while proving nothing. */
describe('a repeated wall-clock time', () => {
  const original = process.env.TZ
  afterEach(() => {
    if (original === undefined)
      delete process.env.TZ
    else
      process.env.TZ = original
  })

  /** History is seeded so this pins a second run for a repeated wall time, not the boot catch-up. */
  it.each([
    // 2026-11-01: New York goes 02:00 EDT -> 01:00 EST, so 01:30 happens twice. The first is 05:30Z.
    ['America/New_York', '30 1 * * *', Date.UTC(2026, 10, 1, 5, 30), Date.UTC(2026, 10, 1, 5, 31), Date.UTC(2026, 10, 1, 8, 0)],
    // 2026-10-25: Berlin's 02:00 happens twice; the first is 00:00Z (CEST), the repeat 01:00Z (CET).
    ['Europe/Berlin', '0 2 * * *', Date.UTC(2026, 9, 25, 0, 0), Date.UTC(2026, 9, 25, 0, 1), Date.UTC(2026, 9, 25, 3, 0)],
    /** Antarctica/Troll has the one two-hour fold: 2026-10-25 01:00 -> 03:00 UTC, so 01:30 happens twice. */
    ['Antarctica/Troll', '30 1 * * *', Date.UTC(2026, 9, 25, 1, 30), Date.UTC(2026, 9, 25, 1, 31), Date.UTC(2026, 9, 25, 4, 0)],
  ])('does not run again for the repeated hour in %s', async (zone, expression, firstRunAt, from, to) => {
    process.env.TZ = zone
    const harness = makeScheduler([{ id: 'nightly', schedule: expression, enabled: true }])
    harness.lastRuns.set('nightly', firstRunAt)

    for (let clock = from; clock <= to; clock += 1000)
      await harness.scheduler.tick(clock)

    expect(harness.runs, 'the same wall-clock time is ONE occurrence').toHaveLength(0)
    harness.scheduler.dispose()
  })

  it('still runs the next night, so the dedup did not swallow the schedule', async () => {
    process.env.TZ = 'America/New_York'
    const harness = makeScheduler([{ id: 'nightly', schedule: '30 1 * * *', enabled: true }])
    harness.lastRuns.set('nightly', Date.UTC(2026, 10, 1, 5, 30))

    for (let clock = Date.UTC(2026, 10, 1, 5, 31); clock <= Date.UTC(2026, 10, 1, 7, 30); clock += 60_000)
      await harness.scheduler.tick(clock)
    for (let clock = Date.UTC(2026, 10, 2, 4, 30); clock <= Date.UTC(2026, 10, 2, 7, 30); clock += 60_000)
      await harness.scheduler.tick(clock)

    expect(harness.runs, 'the following night still runs').toHaveLength(1)
    harness.scheduler.dispose()
  })
})

describe('a restart during a run', () => {
  it('sees the occurrence as claimed, rather than missed', async () => {
    const harness = makeScheduler([job({ schedule: '0 3 * * *' })])
    const occurrence = local(2026, 5, 10, 3, 0, 0)
    // The run's durable `running` claim, as history.lastEventAt(id, 'job-run') answers it after a restart.
    harness.lastRuns.set('nightly', occurrence)

    harness.scheduler.tick(occurrence + 30_000)

    expect(harness.runs, 'a run already on record must not be started again').toHaveLength(0)
    harness.scheduler.dispose()
  })

  it('still runs an occurrence that no record covers', async () => {
    const harness = makeScheduler([job({ schedule: '0 3 * * *' })])
    const occurrence = local(2026, 5, 10, 3, 0, 0)
    harness.lastRuns.set('nightly', local(2026, 5, 9, 3, 0, 0))

    harness.scheduler.tick(occurrence + 30_000)

    expect(harness.runs, 'a missed occurrence still runs once').toHaveLength(1)
    harness.scheduler.dispose()
  })
})

/** Asserts a ratio against a single tick, not a stopwatch: a wall-clock bound rots as machines get faster. */
describe('the tick cache', () => {
  function ticker(count: number) {
    const rare = Array.from({ length: count }, (_, index) => `${index} ${index} 31 4 *`)
    const harness = makeScheduler(rare.map((schedule, index) => job({ id: `j${index}`, schedule })))
    return { harness, start: local(2026, 5, 1, 12, 0, 0) }
  }

  it('costs one scan per schedule for a minute of ticks, not one per tick', async () => {
    const { harness, start } = ticker(6)
    // Warm the JIT, then measure the first tick of the minute on its own.
    await harness.scheduler.tick(start - 120_000)
    const singleBegan = Date.now()
    await harness.scheduler.tick(start)
    const single = Math.max(Date.now() - singleBegan, 1)

    const minuteBegan = Date.now()
    for (let second = 1; second < 60; second += 1)
      await harness.scheduler.tick(start + second * 1000)
    const rest = Date.now() - minuteBegan

    expect(harness.runs, 'none of these ever comes due').toHaveLength(0)
    // Without the cache the other 59 ticks cost ~59x the first; a factor of 10 leaves room for timer noise.
    expect(rest, `first tick ${single}ms, remaining 59 ticks ${rest}ms`).toBeLessThan(single * 10)
    harness.scheduler.dispose()
  })
})

describe('a rare but valid schedule', () => {
  it('stays silent for a leap day, and still warns for an impossible date', async () => {
    const leap = makeScheduler([job({ id: 'leap', schedule: '0 0 29 2 *' })])
    for (let second = 0; second < 60; second += 1)
      await leap.scheduler.tick(local(2026, 5, 1, 12, 0, 0) + second * 1000)
    expect(leap.scheduler.clock('leap')?.reportedProblem, 'a leap day is valid, not broken').toBeNull()
    expect(leap.runs).toHaveLength(0)
    leap.scheduler.dispose()

    const impossible = makeScheduler([job({ id: 'never', schedule: '0 0 31 4 *' })])
    await impossible.scheduler.tick(local(2026, 5, 1, 12, 0, 0))
    expect(impossible.scheduler.clock('never')?.reportedProblem, '31 April cannot occur').toContain('past year')
    impossible.scheduler.dispose()
  })
})
