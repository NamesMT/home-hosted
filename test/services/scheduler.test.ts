import type { ScheduledJob } from '#src/services/scheduler'
import process from 'node:process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { logger } from '#src/helpers/logger'
import { JobScheduler } from '#src/services/scheduler'

/** Every date is a local new Date(...), the wall clock the parser reads, so this holds in any timezone. */

function local(year: number, month: number, day: number, hour: number, minute: number, second = 0): number {
  return new Date(year, month - 1, day, hour, minute, second, 0).getTime()
}

interface Harness {
  scheduler: JobScheduler
  runs: Array<{ id: string, trigger: string, occurrence: number }>
  skips: Array<{ id: string, occurrence: number }>
  running: Set<string>
  /** The durable last start per job, as the run ledger answers it. */
  lastStarts: Map<string, number>
}

function makeScheduler(entries: ScheduledJob[]): Harness {
  const harness: Harness = {
    scheduler: undefined as unknown as JobScheduler,
    runs: [],
    skips: [],
    running: new Set(),
    lastStarts: new Map(),
  }
  harness.scheduler = new JobScheduler({
    jobs: () => entries,
    isRunning: id => harness.running.has(id),
    start: (id, trigger, occurrence) => {
      harness.runs.push({ id, trigger, occurrence })
    },
    skipped: (id, occurrence) => {
      harness.skips.push({ id, occurrence })
    },
    lastStartedAt: id => harness.lastStarts.get(id) ?? null,
  })
  return harness
}

function job(overrides: Partial<ScheduledJob> = {}): ScheduledJob {
  return { id: 'nightly', schedule: '0 3 * * *', enabled: true, catchUp: true, ...overrides }
}

/** reportUnreachable promises "once, not every tick", so only counting the real logger.warn calls checks it. */
function warnSpy(): string[] {
  const lines: string[] = []
  vi.spyOn(logger, 'warn').mockImplementation((...args: unknown[]) => {
    lines.push(args.map(String).join(' '))
  })
  return lines
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('one run per occurrence', () => {
  it('skips manual jobs even with catch-up and forgets a cleared clock', () => {
    const entry = job({ schedule: '' })
    const { scheduler, runs } = makeScheduler([entry])
    const tick = (minute: number) => scheduler.tick(local(2026, 1, 1, 12, minute))
    tick(0)
    entry.schedule = '* * * * *'
    tick(1)
    tick(2)
    entry.schedule = ''
    tick(3)
    entry.schedule = '* * * * *'
    tick(4)
    expect(runs).toHaveLength(1)
    expect(runs[0]?.occurrence).toBe(local(2026, 1, 1, 12, 2))
  })

  it('starts the run at its minute, and not again on a later tick of the same minute', () => {
    const harness = makeScheduler([job()])
    harness.scheduler.tick(local(2026, 3, 10, 2, 59))
    harness.scheduler.tick(local(2026, 3, 10, 3, 0, 0))
    expect(harness.runs).toEqual([{ id: 'nightly', trigger: 'schedule', occurrence: local(2026, 3, 10, 3, 0) }])

    for (const second of [1, 2, 30, 59])
      harness.scheduler.tick(local(2026, 3, 10, 3, 0, second))
    expect(harness.runs).toHaveLength(1)
  })

  it('still starts exactly one run when the tick is late, or the loop was busy', () => {
    const harness = makeScheduler([job()])
    harness.scheduler.tick(local(2026, 3, 10, 2, 59))
    harness.scheduler.tick(local(2026, 3, 10, 3, 7))
    expect(harness.runs).toHaveLength(1)
    expect(harness.runs[0]!.occurrence).toBe(local(2026, 3, 10, 3, 0, 0))
  })

  it('runs once at each occurrence, not on the ticks between them', () => {
    const harness = makeScheduler([job({ schedule: '*/15 * * * *' })])
    harness.scheduler.tick(local(2026, 3, 10, 8, 59))
    harness.scheduler.tick(local(2026, 3, 10, 9, 0))
    harness.scheduler.tick(local(2026, 3, 10, 9, 1))
    harness.scheduler.tick(local(2026, 3, 10, 9, 14))
    expect(harness.runs).toHaveLength(1)
    harness.scheduler.tick(local(2026, 3, 10, 9, 15))
    expect(harness.runs).toHaveLength(2)
    expect(harness.runs[1]!.occurrence).toBe(local(2026, 3, 10, 9, 15))
  })

  it('runs every job it is given', () => {
    const harness = makeScheduler([job({ id: 'a' }), job({ id: 'b' })])
    harness.scheduler.tick(local(2026, 3, 10, 2, 59))
    harness.scheduler.tick(local(2026, 3, 10, 3, 0))
    expect(harness.runs.map(run => run.id).sort()).toEqual(['a', 'b'])
  })

  it('never runs a disabled job', () => {
    const harness = makeScheduler([job({ enabled: false })])
    harness.scheduler.tick(local(2026, 3, 10, 2, 59))
    harness.scheduler.tick(local(2026, 3, 10, 3, 0))
    expect(harness.runs).toHaveLength(0)
  })
})

describe('only the boot catch-up runs a past occurrence', () => {
  it('runs nothing when a job is enabled again after its occurrence passed', () => {
    const entries = [job()]
    const harness = makeScheduler(entries)
    harness.scheduler.tick(local(2026, 3, 9, 4, 0))
    entries[0] = job({ enabled: false })
    harness.scheduler.tick(local(2026, 3, 10, 2, 0))
    // 03:00 passes while it is off.
    harness.scheduler.tick(local(2026, 3, 10, 3, 0))
    entries[0] = job({ enabled: true })
    harness.scheduler.tick(local(2026, 3, 10, 9, 0))
    expect(harness.runs, 'enabling is not a reason to run the 03:00 it was off for').toEqual([])

    harness.scheduler.tick(local(2026, 3, 11, 3, 0))
    expect(harness.runs.map(run => run.occurrence)).toEqual([local(2026, 3, 11, 3, 0)])
  })

  it('runs nothing when a schedule is edited to one whose last occurrence just passed', () => {
    const entries = [job({ schedule: '0 3 * * *' })]
    const harness = makeScheduler(entries)
    harness.scheduler.tick(local(2026, 3, 10, 9, 0))
    entries[0] = job({ schedule: '0 8 * * *' })
    harness.scheduler.tick(local(2026, 3, 10, 9, 0, 1))
    expect(harness.runs, 'a new schedule waits for its next occurrence').toEqual([])

    harness.scheduler.tick(local(2026, 3, 11, 8, 0))
    expect(harness.runs.map(run => run.occurrence)).toEqual([local(2026, 3, 11, 8, 0)])
  })

  it('does not run a job declared after the panel started', () => {
    const entries: ScheduledJob[] = []
    const harness = makeScheduler(entries)
    harness.scheduler.tick(local(2026, 3, 10, 9, 44))
    entries.push(job({ id: 'brand-new' }))
    harness.lastStarts.set('brand-new', local(2026, 3, 1, 3, 0))
    harness.scheduler.tick(local(2026, 3, 10, 9, 44, 1))
    harness.scheduler.tick(local(2026, 3, 10, 11, 0))
    expect(harness.runs, 'a job born mid-morning must not make up a 03:00 it never saw').toHaveLength(0)

    harness.scheduler.tick(local(2026, 3, 11, 3, 0))
    expect(harness.runs.map(run => run.occurrence)).toEqual([local(2026, 3, 11, 3, 0)])
  })

  it('runs the missed occurrence at boot, once, marked as a catch-up', () => {
    const harness = makeScheduler([job()])
    harness.lastStarts.set('nightly', local(2026, 3, 3, 3, 0, 5))
    harness.scheduler.tick(local(2026, 3, 10, 11, 0))
    expect(harness.runs).toEqual([{ id: 'nightly', trigger: 'catch-up', occurrence: local(2026, 3, 10, 3, 0) }])
    harness.scheduler.tick(local(2026, 3, 10, 11, 0, 1))
    expect(harness.runs, 'one occurrence, not one per missed day').toHaveLength(1)
  })

  it('does not catch up a job that never ran: an upgrade must not fire every job at once', () => {
    const harness = makeScheduler([job()])
    harness.scheduler.tick(local(2026, 3, 10, 11, 0))
    expect(harness.runs).toEqual([])
  })

  it('does not catch up a job with catchUp off', () => {
    const harness = makeScheduler([job({ catchUp: false })])
    harness.lastStarts.set('nightly', local(2026, 3, 3, 3, 0))
    harness.scheduler.tick(local(2026, 3, 10, 11, 0))
    expect(harness.runs).toEqual([])
  })

  it('does not run an occurrence the durable history already covers', () => {
    const harness = makeScheduler([job()])
    harness.lastStarts.set('nightly', local(2026, 3, 10, 3, 0, 0))
    harness.scheduler.tick(local(2026, 3, 10, 3, 30))
    harness.scheduler.tick(local(2026, 3, 10, 3, 31))
    expect(harness.runs).toHaveLength(0)
  })

  it('treats a file that was broken at boot and fixed later as a later sight, not boot', () => {
    const entries: ScheduledJob[] = []
    const harness = makeScheduler(entries)
    // Boot with nothing runnable (the file did not parse).
    harness.scheduler.tick(local(2026, 3, 10, 9, 0))
    harness.lastStarts.set('nightly', local(2026, 3, 3, 3, 0))
    entries.push(job())
    harness.scheduler.tick(local(2026, 3, 10, 9, 5))
    expect(harness.runs).toEqual([])
  })
})

describe('an overlapping run is skipped, not queued', () => {
  it('skips the occurrence once, and runs the next one after the first ends', () => {
    const harness = makeScheduler([job({ schedule: '*/5 * * * *' })])
    harness.scheduler.tick(local(2026, 3, 10, 8, 59))
    harness.scheduler.tick(local(2026, 3, 10, 9, 0))
    harness.running.add('nightly')

    harness.scheduler.tick(local(2026, 3, 10, 9, 5))
    harness.scheduler.tick(local(2026, 3, 10, 9, 5, 30))
    expect(harness.runs).toHaveLength(1)
    expect(harness.skips).toEqual([{ id: 'nightly', occurrence: local(2026, 3, 10, 9, 5) }])

    harness.running.delete('nightly')
    harness.scheduler.tick(local(2026, 3, 10, 9, 10))
    expect(harness.runs).toHaveLength(2)
  })
})

describe('a schedule that cannot come due', () => {
  it('is reported once, not on every tick', () => {
    const warns = warnSpy()
    const harness = makeScheduler([job({ schedule: '0 0 31 4 *' })])
    for (let second = 0; second < 60; second++)
      harness.scheduler.tick(local(2026, 3, 10, 11, 0, second))

    expect(harness.runs).toHaveLength(0)
    expect(warns.filter(line => line.includes('31 April')), 'one line for a standing problem').toHaveLength(1)
  })

  it('is reported again when it is fixed and then broken again', () => {
    const warns = warnSpy()
    const entries = [job({ schedule: '0 0 31 4 *' })]
    const harness = makeScheduler(entries)
    harness.scheduler.tick(local(2026, 3, 10, 11, 0))
    entries[0] = job({ schedule: '0 3 * * *' })
    harness.scheduler.tick(local(2026, 3, 10, 11, 0, 1))
    entries[0] = job({ schedule: '0 0 31 4 *' })
    harness.scheduler.tick(local(2026, 3, 10, 11, 0, 2))
    expect(warns.filter(line => line.includes('31 April')), 'a new problem is worth saying').toHaveLength(2)
  })

  it('stays silent for a leap day, which is rare but valid', () => {
    const warns = warnSpy()
    const harness = makeScheduler([job({ id: 'leap', schedule: '0 0 29 2 *' })])
    for (let second = 0; second < 60; second += 1)
      harness.scheduler.tick(local(2026, 5, 1, 12, 0, 0) + second * 1000)
    expect(warns).toEqual([])
    expect(harness.runs).toHaveLength(0)
  })
})

describe('dispose', () => {
  it('stops ticking, so a torn-down panel starts nothing', () => {
    const harness = makeScheduler([job()])
    harness.scheduler.tick(local(2026, 3, 10, 2, 59))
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

  it.each([
    // 2026-11-01: New York goes 02:00 EDT -> 01:00 EST, so 01:30 happens twice. The first is 05:30Z.
    ['America/New_York', '30 1 * * *', Date.UTC(2026, 10, 1, 5, 0), Date.UTC(2026, 10, 1, 8, 0)],
    // 2026-10-25: Berlin's 02:00 happens twice; the first is 00:00Z (CEST), the repeat 01:00Z (CET).
    ['Europe/Berlin', '0 2 * * *', Date.UTC(2026, 9, 24, 23, 30), Date.UTC(2026, 9, 25, 3, 0)],
    /** Antarctica/Troll has the one two-hour fold: 03:00 (UTC+2) back to 01:00 (UTC), so 01:30 happens at 23:30Z and 01:30Z. */
    ['Antarctica/Troll', '30 1 * * *', Date.UTC(2026, 9, 24, 23, 0), Date.UTC(2026, 9, 25, 4, 0)],
  ])('runs once for the repeated hour in %s', (zone, expression, from, to) => {
    process.env.TZ = zone
    const harness = makeScheduler([job({ schedule: expression })])
    for (let clock = from; clock <= to; clock += 1000)
      harness.scheduler.tick(clock)
    expect(harness.runs, 'the same wall-clock time is ONE occurrence').toHaveLength(1)
    harness.scheduler.dispose()
  })
})

/** Asserts a ratio against a single tick, not a stopwatch: a wall-clock bound rots as machines get faster. */
describe('the tick cache', () => {
  it('costs one scan per schedule for a minute of ticks, not one per tick', () => {
    const rare = Array.from({ length: 6 }, (_, index) => `${index} ${index} 31 4 *`)
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined)
    const harness = makeScheduler(rare.map((schedule, index) => job({ id: `j${index}`, schedule })))
    const start = local(2026, 5, 1, 12, 0, 0)
    // Warm the JIT, then measure the first tick of the minute on its own.
    harness.scheduler.tick(start - 120_000)
    const singleBegan = Date.now()
    harness.scheduler.tick(start)
    const single = Math.max(Date.now() - singleBegan, 1)

    const minuteBegan = Date.now()
    for (let second = 1; second < 60; second += 1)
      harness.scheduler.tick(start + second * 1000)
    const rest = Date.now() - minuteBegan

    expect(harness.runs, 'none of these ever comes due').toHaveLength(0)
    // Without the cache the other 59 ticks cost ~59x the first; a factor of 10 leaves room for timer noise.
    expect(rest, `first tick ${single}ms, remaining 59 ticks ${rest}ms`).toBeLessThan(single * 10)
    harness.scheduler.dispose()
  })
})
