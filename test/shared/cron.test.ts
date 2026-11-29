import process from 'node:process'
import { afterEach, describe, expect, it } from 'vitest'
import { cronClock, cronDueAt, cronProblem, cronSummary, nextCronRun, parseCron, previousCronRun } from '#src/shared/cron'

/** Expectations use a local `new Date(...)`, the parser's own wall clock, so the suite holds in any timezone. */

function spec(expression: string) {
  const parsed = parseCron(expression)
  if (!parsed.ok)
    throw new Error(`expected "${expression}" to parse: ${parsed.problem}`)
  return parsed.spec
}

function local(year: number, month: number, day: number, hour: number, minute: number): Date {
  return new Date(year, month - 1, day, hour, minute, 0, 0)
}

describe('parseCron', () => {
  it('reads the five fields, with `*` as the whole range', () => {
    const parsed = spec('* * * * *')
    expect(parsed.minutes.size).toBe(60)
    expect(parsed.hours.size).toBe(24)
    expect(parsed.daysOfMonth.size).toBe(31)
    expect(parsed.months.size).toBe(12)
    expect(parsed.daysOfWeek.size).toBe(7)
    expect(parsed.domRestricted).toBe(false)
    expect(parsed.dowRestricted).toBe(false)
  })

  it('reads ranges, steps, lists and every mixture of them', () => {
    expect([...spec('1-5 * * * *').minutes].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5])
    expect([...spec('*/5 * * * *').minutes].sort((a, b) => a - b)).toEqual([0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55])
    expect([...spec('1-10/2 * * * *').minutes].sort((a, b) => a - b)).toEqual([1, 3, 5, 7, 9])
    expect([...spec('1,3,5 * * * *').minutes].sort((a, b) => a - b)).toEqual([1, 3, 5])
    expect([...spec('5/20 * * * *').minutes].sort((a, b) => a - b)).toEqual([5, 25, 45])
    expect([...spec('1,3-4,3 * * * *').minutes].sort((a, b) => a - b)).toEqual([1, 3, 4])
  })

  it('reads month and weekday names, case-insensitively', () => {
    expect([...spec('0 0 1 jan *').months]).toEqual([1])
    expect([...spec('0 0 1 JAN,Dec *').months].sort((a, b) => a - b)).toEqual([1, 12])
    expect([...spec('0 0 * * mon').daysOfWeek]).toEqual([1])
    expect([...spec('0 0 * * Sun,Sat').daysOfWeek].sort((a, b) => a - b)).toEqual([0, 6])
    expect([...spec('0 9 * * mon-fri').daysOfWeek].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5])
  })

  it('folds Sunday 7 into Sunday 0, so one day has one number', () => {
    expect([...spec('0 0 * * 7').daysOfWeek]).toEqual([0])
    expect([...spec('0 0 * * 0,7').daysOfWeek]).toEqual([0])
    expect(spec('0 0 * * 0-7').daysOfWeek.size).toBe(7)
  })

  it('refuses a 6-field expression, naming how many fields an expression has', () => {
    const parsed = parseCron('0 0 0 * * *')
    expect(parsed.ok).toBe(false)
    expect(parsed.ok ? '' : parsed.problem).toMatch(/5 fields/)
    expect(parsed.ok ? '' : parsed.problem).toMatch(/has 6/)
    expect(parseCron('0 0 * *').ok).toBe(false)
  })

  it('refuses a macro, and says this release takes 5 fields', () => {
    for (const macro of ['@reboot', '@daily', '@hourly', '@every 5m']) {
      const parsed = parseCron(macro)
      expect(parsed.ok, macro).toBe(false)
      expect(parsed.ok ? '' : parsed.problem, macro).toMatch(/5-field/)
    }
  })

  it('refuses an empty schedule, a bad number, a backwards range and an unknown name', () => {
    expect(parseCron('').ok).toBe(false)
    expect(parseCron('   ').ok).toBe(false)

    const outOfRange = parseCron('60 * * * *')
    expect(outOfRange.ok).toBe(false)
    expect(outOfRange.ok ? '' : outOfRange.problem).toMatch(/minute must be between 0 and 59/)

    const backwards = parseCron('0 0 * * fri-mon')
    expect(backwards.ok).toBe(false)
    expect(backwards.ok ? '' : backwards.problem).toMatch(/counts backwards/)

    const misspelt = parseCron('0 0 * jnu *')
    expect(misspelt.ok).toBe(false)
    expect(misspelt.ok ? '' : misspelt.problem).toMatch(/jnu/)

    expect(parseCron('0 0 mon * *').ok).toBe(false)
    expect(parseCron('*/0 * * * *').ok).toBe(false)
    expect(parseCron('1,,2 * * * *').ok).toBe(false)
    expect(parseCron('1-2-3 * * * *').ok).toBe(false)
  })

  it('tolerates the whitespace a person pastes', () => {
    expect(parseCron('  0   3  *  *  * ').ok).toBe(true)
    expect(parseCron('0\t3\t*\t*\t*').ok).toBe(true)
  })
})

describe('cronDueAt', () => {
  it('matches a minute inside the set and not one outside it', () => {
    const daily = spec('0 3 * * *')
    expect(cronDueAt(daily, local(2026, 3, 10, 3, 0))).toBe(true)
    expect(cronDueAt(daily, local(2026, 3, 10, 3, 1))).toBe(false)
    expect(cronDueAt(daily, local(2026, 3, 10, 4, 0))).toBe(false)
  })

  it('matches a name range, a step and a month restriction', () => {
    const workday = spec('30 9 * * mon-fri')
    expect(cronDueAt(workday, local(2026, 3, 10, 9, 30))).toBe(true) // a Tuesday
    expect(cronDueAt(workday, local(2026, 3, 14, 9, 30))).toBe(false) // a Saturday
    expect(cronDueAt(workday, local(2026, 3, 10, 9, 31))).toBe(false)

    const quarters = spec('0 0 1 1,4,7,10 *')
    expect(cronDueAt(quarters, local(2026, 4, 1, 0, 0))).toBe(true)
    expect(cronDueAt(quarters, local(2026, 5, 1, 0, 0))).toBe(false)

    const everyFive = spec('*/5 * * * *')
    expect(cronDueAt(everyFive, local(2026, 3, 10, 11, 25))).toBe(true)
    expect(cronDueAt(everyFive, local(2026, 3, 10, 11, 26))).toBe(false)
  })

  it('treats the two day fields as an OR when both are restricted, and an AND for a lone one when both are restricted, and ANDs a lone one', () => {
    // First of the month, or any Monday: Vixie cron's rule, which is what a person writing this means.
    const either = spec('0 0 1 * mon')
    expect(cronDueAt(either, local(2026, 3, 1, 0, 0)), 'the 1st').toBe(true)
    expect(cronDueAt(either, local(2026, 3, 9, 0, 0)), 'a Monday').toBe(true)
    expect(cronDueAt(either, local(2026, 3, 10, 0, 0)), 'a Tuesday that is not the 1st').toBe(false)

    const firstOnly = spec('0 0 1 * *')
    expect(cronDueAt(firstOnly, local(2026, 3, 1, 0, 0))).toBe(true)
    expect(cronDueAt(firstOnly, local(2026, 3, 2, 0, 0))).toBe(false)

    const mondayOnly = spec('0 0 * * mon')
    expect(cronDueAt(mondayOnly, local(2026, 3, 9, 0, 0))).toBe(true)
    expect(cronDueAt(mondayOnly, local(2026, 3, 10, 0, 0))).toBe(false)
  })
})

describe('nextCronRun', () => {
  it('finds the next minute after `from`, never `from` itself', () => {
    const everyMinute = spec('* * * * *')
    expect(nextCronRun(everyMinute, local(2026, 3, 10, 3, 0))).toBe(local(2026, 3, 10, 3, 1).getTime())

    const daily = spec('0 3 * * *')
    expect(nextCronRun(daily, local(2026, 3, 10, 2, 59))).toBe(local(2026, 3, 10, 3, 0).getTime())
    // At 03:00 that minute is already handled; re-reporting it would run the job twice.
    expect(nextCronRun(daily, local(2026, 3, 10, 3, 0))).toBe(local(2026, 3, 11, 3, 0).getTime())
  })

  it('crosses a day, a month and a year boundary', () => {
    const monthly = spec('0 0 1 * *')
    expect(nextCronRun(monthly, local(2026, 3, 15, 12, 0))).toBe(local(2026, 4, 1, 0, 0).getTime())
    expect(nextCronRun(monthly, local(2026, 12, 15, 12, 0))).toBe(local(2027, 1, 1, 0, 0).getTime())
  })

  it('finds a weekday range and a stepped hour', () => {
    const workday = spec('30 9 * * mon-fri')
    // Friday 10:00 → Monday 09:30.
    expect(nextCronRun(workday, local(2026, 3, 13, 10, 0))).toBe(local(2026, 3, 16, 9, 30).getTime())
    const everyTwo = spec('0 */2 * * *')
    expect(nextCronRun(everyTwo, local(2026, 3, 10, 3, 10))).toBe(local(2026, 3, 10, 4, 0).getTime())
  })

  it('answers null for a day that cannot occur, rather than looping', () => {
    expect(nextCronRun(spec('0 0 31 4 *'), local(2026, 3, 10, 0, 0))).toBeNull()
  })

  it('finds 29 February when the year has one', () => {
    expect(nextCronRun(spec('0 0 29 2 *'), local(2026, 3, 10, 0, 0))).toBe(local(2028, 2, 29, 0, 0).getTime())
  })
})

describe('previousCronRun', () => {
  it('reports the occurrence due now, not the next one', () => {
    const daily = spec('0 3 * * *')
    expect(previousCronRun(daily, local(2026, 3, 10, 3, 0))).toBe(local(2026, 3, 10, 3, 0).getTime())
    expect(previousCronRun(daily, local(2026, 3, 10, 3, 0))).toBe(local(2026, 3, 10, 3, 0).getTime())
    expect(previousCronRun(daily, local(2026, 3, 10, 2, 59))).toBe(local(2026, 3, 9, 3, 0).getTime())
  })

  it('ignores the seconds inside the minute', () => {
    const everyMinute = spec('* * * * *')
    const at = new Date(local(2026, 3, 10, 3, 5).getTime() + 47_000)
    expect(previousCronRun(everyMinute, at)).toBe(local(2026, 3, 10, 3, 5).getTime())
  })

  it('round-trips with nextCronRun', () => {
    const weekly = spec('15 4 * * sun')
    const from = local(2026, 3, 10, 12, 0)
    const next = nextCronRun(weekly, from)!
    expect(previousCronRun(weekly, new Date(next))).toBe(next)
  })
})

describe('cronSummary', () => {
  const of = (expression: string) => cronSummary(spec(expression))

  it('describes the shapes a person actually writes', () => {
    expect(of('*/15 * * * *')).toEqual({ kind: 'everyMinutes', minutes: 15 })
    expect(of('* * * * *')).toEqual({ kind: 'everyMinutes', minutes: 1 })
    expect(of('5 * * * *')).toEqual({ kind: 'hourly', minute: 5 })
    expect(of('0 3 * * *')).toEqual({ kind: 'daily', hour: 3, minute: 0 })
    expect(of('15 4 * * sun')).toEqual({ kind: 'weekly', days: [0], hour: 4, minute: 15 })
    expect(of('0 9 * * mon-fri')).toEqual({ kind: 'weekly', days: [1, 2, 3, 4, 5], hour: 9, minute: 0 })
    expect(of('0 0 1 * *')).toEqual({ kind: 'monthly', day: 1, hour: 0, minute: 0 })
  })

  it('falls back to custom rather than approximating, so the preview cannot lie', () => {
    expect(of('0 3 1,15 * *')).toEqual({ kind: 'custom' })
    expect(of('0 3 * jan mon')).toEqual({ kind: 'custom' })
    expect(of('0-58 * * * *')).toEqual({ kind: 'custom' })
  })
})

describe('cronProblem', () => {
  it('answers null for a valid expression and the sentence for an invalid one', () => {
    expect(cronProblem('0 3 * * *')).toBeNull()
    expect(cronProblem('0 3 * * * *')).toMatch(/5 fields/)
  })
})

describe('cronClock', () => {
  it('zero-pads to a 24-hour clock', () => {
    expect(cronClock(3, 0)).toBe('03:00')
    expect(cronClock(23, 59)).toBe('23:59')
  })
})

/** `TZ` is set per case: the module reads the host's zone on purpose. */
describe('daylight saving', () => {
  // 2026: Berlin springs forward on 29 March (02:00 -> 03:00) and falls back on 25 October.
  const spring = '30 2 * * *'

  /** Pin `TZ`: a UTC CI box has no DST. Node re-reads it for each new `Date`. */
  const original = process.env.TZ
  afterEach(() => {
    if (original === undefined)
      delete process.env.TZ
    else
      process.env.TZ = original
  })

  it('skips a local time that does not exist, rather than inventing an instant', () => {
    process.env.TZ = 'Europe/Berlin'
    const parsed = parseCron(spring)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok)
      return
    for (const from of [new Date(2026, 2, 28, 23, 0), new Date(2026, 2, 29, 0, 0), new Date(2026, 2, 29, 1, 0)]) {
      const next = nextCronRun(parsed.spec, from)
      expect(next).not.toBeNull()
      expect(new Date(next!).getDate(), 'the occurrence is skipped, so this is the 30th').toBe(30)
      expect(new Date(next!).getHours()).toBe(2)
      expect(new Date(next!).getMinutes()).toBe(30)
    }
    for (const [hour, minute] of [[1, 59], [2, 0], [3, 0], [3, 30]] as const)
      expect(cronDueAt(parsed.spec, new Date(2026, 2, 29, hour, minute)), `${hour}:${minute} must not be due`).toBe(false)
  })

  it('runs on the first of the two autumn occurrences', () => {
    process.env.TZ = 'Europe/Berlin'
    const parsed = parseCron(spring)
    if (!parsed.ok)
      throw new Error('parse failed')
    const next = nextCronRun(parsed.spec, new Date(2026, 9, 24, 12, 0))
    expect(next).not.toBeNull()
    const at = new Date(next!)
    expect(at.getDate(), 'the 25th, not a day later').toBe(25)
    expect(at.getHours()).toBe(2)
    expect(at.getMinutes()).toBe(30)
    // The FIRST 02:30 is at +02:00 (CEST); the second, an hour of real time later, is +01:00 (CET).
    expect(at.getTimezoneOffset(), 'the first occurrence is the summer offset').toBe(-120)
  })
})

/** Vixie's rule: both day sets always filter; a star-leading field picks AND, otherwise OR. */
describe('the Vixie day rule', () => {
  const due = (spec: Parameters<typeof cronDueAt>[0], month: number, date: number): boolean =>
    cronDueAt(spec, new Date(2026, month, date, 0, 0))

  it('filters a star-leading step field, so a step of 10 is not every day', () => {
    const parsed = parseCron('0 0 */10 * *')
    expect(parsed.ok).toBe(true)
    if (!parsed.ok)
      return
    // January 2026: the 1st, 11th, 21st and 31st — and nothing between them.
    const days: number[] = []
    for (let date = 1; date <= 31; date += 1) {
      if (due(parsed.spec, 0, date))
        days.push(date)
    }
    expect(days, 'a step over the days still selects days').toEqual([1, 11, 21, 31])
  })

  it('and-s a star-leading day field with a weekday, because a star takes that branch', () => {
    const parsed = parseCron('0 0 */2 * 1')
    expect(parsed.ok).toBe(true)
    if (!parsed.ok)
      return
    expect(due(parsed.spec, 0, 5), 'Mon 5 Jan, odd').toBe(true)
    expect(due(parsed.spec, 0, 12), 'Mon 12 Jan, even').toBe(false)
    expect(due(parsed.spec, 0, 6), 'Tue 6 Jan').toBe(false)
  })

  it('or-s two restricted fields, so the 1st and 15th and every Sunday', () => {
    const parsed = parseCron('0 0 1,15 * 0')
    expect(parsed.ok).toBe(true)
    if (!parsed.ok)
      return
    expect(due(parsed.spec, 0, 1), 'Thu 1 Jan, the 1st').toBe(true)
    expect(due(parsed.spec, 0, 15), 'Thu 15 Jan, the 15th').toBe(true)
    expect(due(parsed.spec, 0, 4), 'Sun 4 Jan').toBe(true)
    expect(due(parsed.spec, 0, 6), 'Tue 6 Jan').toBe(false)
  })

  it('runs only on Sundays when the day field is a bare star', () => {
    const parsed = parseCron('0 0 * * 0')
    expect(parsed.ok).toBe(true)
    if (!parsed.ok)
      return
    expect(due(parsed.spec, 0, 4), 'Sun 4 Jan').toBe(true)
    expect(due(parsed.spec, 0, 5), 'Mon 5 Jan').toBe(false)
  })
})

describe('a summary built from the sets', () => {
  it('reads a spelled-out full range as daily', () => {
    for (const expression of ['0 0 * * *', '0 0 * * 0-6', '0 0 * * 0-6/1']) {
      const parsed = parseCron(expression)
      expect(parsed.ok, expression).toBe(true)
      if (!parsed.ok)
        continue
      expect(cronSummary(parsed.spec), expression).toEqual({ kind: 'daily', hour: 0, minute: 0 })
    }
  })

  it('still names a real weekday list, and leaves the ambiguous shapes to `custom`', () => {
    const weekdays = parseCron('0 0 * * 1-5')
    if (weekdays.ok)
      expect(cronSummary(weekdays.spec)).toEqual({ kind: 'weekly', days: [1, 2, 3, 4, 5], hour: 0, minute: 0 })

    for (const expression of ['0 0 1 * 1', '0 0 1,15 * *']) {
      const parsed = parseCron(expression)
      if (parsed.ok)
        expect(cronSummary(parsed.spec), expression).toEqual({ kind: 'custom' })
    }
  })
})

/** From 2096-03-01 the next 29 February is 2104, since 2100 is not a leap year. */
describe('a leap day past a non-leap century', () => {
  it('finds 2104 from 2096, and still refuses an impossible date', () => {
    const leap = parseCron('0 0 29 2 *')
    expect(leap.ok).toBe(true)
    if (leap.ok) {
      for (const year of [2096, 2097, 2099]) {
        const next = nextCronRun(leap.spec, new Date(year, 2, 1))
        expect(next, `from ${year}`).not.toBeNull()
        const at = new Date(next!)
        expect(at.getFullYear(), `from ${year} the next leap day is 2104`).toBe(2104)
        expect(at.getMonth()).toBe(1)
        expect(at.getDate()).toBe(29)
      }
    }
    const impossible = parseCron('0 0 31 4 *')
    if (impossible.ok)
      expect(nextCronRun(impossible.spec, new Date(2026, 0, 1))).toBeNull()
  })
})
