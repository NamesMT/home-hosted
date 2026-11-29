/** A 5-field cron expression (no macros) in the host's local timezone. Shared with the UIs: no `node:`. */
export interface CronSpec {
  minutes: Set<number>
  hours: Set<number>
  daysOfMonth: Set<number>
  months: Set<number>
  /** `0` and `7` both mean Sunday, so both are in here. */
  daysOfWeek: Set<number>
  /** Vixie cron: when **both** day fields are restricted, a day matching *either* is due. */
  domRestricted: boolean
  dowRestricted: boolean
}

export type CronParse
  = | { ok: true, spec: CronSpec }
    | { ok: false, problem: string }

const MONTH_NAMES = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'] as const
const DAY_NAMES = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const

interface FieldSpec {
  label: string
  min: number
  max: number
  names?: readonly string[]
  /** How a name maps to a number: month names are 1-based, weekday names 0-based. */
  nameBase?: number
}

const FIELDS: readonly FieldSpec[] = [
  { label: 'minute', min: 0, max: 59 },
  { label: 'hour', min: 0, max: 23 },
  { label: 'day-of-month', min: 1, max: 31 },
  { label: 'month', min: 1, max: 12, names: MONTH_NAMES, nameBase: 1 },
  { label: 'day-of-week', min: 0, max: 7, names: DAY_NAMES, nameBase: 0 },
]

const FIELD_COUNT_MESSAGE = 'a cron expression has 5 fields (minute hour day-of-month month day-of-week) — seconds and @macros are not supported'

/** A single number, a name, or `a-b` — the part a `/step` may follow. */
function parseAtom(text: string, field: FieldSpec, raw: string): { value: number } | { problem: string } {
  const lower = text.toLowerCase()
  // `indexOf` answers -1 for an unknown name, and -1 must not be read as a name.
  const named = field.names === undefined ? -1 : (field.names as readonly string[]).indexOf(lower)
  if (named >= 0) {
    const value = field.nameBase === 1 ? named + 1 : named
    return { value }
  }
  // A name this field does not know is a typo, not a number: say which names exist.
  if (/^[a-z]+$/.test(lower)) {
    return {
      problem: field.names === undefined
        ? `${field.label} does not take a name (was "${text}")`
        : `${field.label}: "${text}" is not one of ${field.names.join(', ')}`,
    }
  }
  if (!/^\d+$/.test(text))
    return { problem: `${field.label}: "${text}" is not a number, a name, a range or a step` }
  const value = Number(text)
  if (value < field.min || value > field.max)
    return { problem: `${field.label} must be between ${field.min} and ${field.max} (was "${text}" in "${raw}")` }
  return { value }
}

/** One comma-separated part: `*`, `n`, `a-b`, each with an optional `/step`. */
function parsePart(part: string, field: FieldSpec, raw: string): { values: number[] } | { problem: string } {
  const [rangeText, stepText, ...rest] = part.split('/')
  if (rest.length > 0)
    return { problem: `${field.label}: "${part}" has more than one step` }

  let step = 1
  if (stepText !== undefined) {
    if (!/^\d+$/.test(stepText))
      return { problem: `${field.label}: the step in "${part}" must be a whole number` }
    // `*/0` never comes due; refusing it beats a schedule that silently never runs.
    if (Number(stepText) < 1)
      return { problem: `${field.label}: the step in "${part}" must be at least 1` }
    step = Number(stepText)
  }

  const values: number[] = []
  if (rangeText === '*') {
    for (let value = field.min; value <= field.max; value += step) values.push(value)
    return { values }
  }

  const bounds = rangeText!.split('-')
  if (bounds.length > 2)
    return { problem: `${field.label}: "${part}" is not a range` }
  const low = parseAtom(bounds[0]!, field, raw)
  if ('problem' in low)
    return low
  // `n/step` is `n-max/step` (GNU cron), so `5/20` means 05, 25, 45 rather than minute 5 alone.
  const high = bounds.length === 1
    ? (stepText === undefined ? low : { value: field.max })
    : parseAtom(bounds[1]!, field, raw)
  if ('problem' in high)
    return high
  if (high.value < low.value)
    return { problem: `${field.label}: the range "${part}" counts backwards (${low.value} to ${high.value})` }
  for (let value = low.value; value <= high.value; value += step) values.push(value)
  return { values }
}

function parseField(text: string, field: FieldSpec): { values: Set<number> } | { problem: string } {
  const values = new Set<number>()
  for (const part of text.split(',')) {
    if (part.length === 0)
      return { problem: `${field.label}: "${text}" has an empty element between commas` }
    const parsed = parsePart(part, field, text)
    if ('problem' in parsed)
      return parsed
    for (const value of parsed.values) values.add(value)
  }
  // `7` is Sunday as well as `0`; keep one so "next Sunday" is unambiguous.
  if (field.label === 'day-of-week' && values.has(7)) {
    values.delete(7)
    values.add(0)
  }
  return { values }
}

export function parseCron(expression: string): CronParse {
  const trimmed = expression.trim()
  if (trimmed.length === 0)
    return { ok: false, problem: 'the schedule is empty — a cron expression looks like "0 3 * * *"' }
  if (trimmed.startsWith('@'))
    return { ok: false, problem: `"${trimmed}" is a cron macro, and this release supports 5-field expressions only (e.g. "0 3 * * *")` }

  const fields = trimmed.split(/\s+/)
  if (fields.length !== 5) {
    return {
      ok: false,
      problem: `${FIELD_COUNT_MESSAGE}; "${trimmed}" has ${fields.length}`,
    }
  }

  const sets: Array<Set<number>> = []
  for (const [index, field] of FIELDS.entries()) {
    const parsed = parseField(fields[index]!, field)
    if ('problem' in parsed)
      return { ok: false, problem: parsed.problem }
    sets.push(parsed.values)
  }

  return {
    ok: true,
    spec: {
      minutes: sets[0]!,
      hours: sets[1]!,
      daysOfMonth: sets[2]!,
      months: sets[3]!,
      daysOfWeek: sets[4]!,
      // Vixie's test is whether the field **begins with `*`**: `*/2` is still a wildcard for the OR rule.
      domRestricted: !fields[2]!.startsWith('*'),
      dowRestricted: !fields[4]!.startsWith('*'),
    },
  }
}

/** What is wrong with a schedule, or `null` when it parses. */
export function cronProblem(expression: string): string | null {
  const parsed = parseCron(expression)
  return parsed.ok ? null : parsed.problem
}

function dayMatches(spec: CronSpec, date: Date): boolean {
  // Both sets always filter; the star flags only choose AND vs OR.
  const dom = spec.daysOfMonth.has(date.getDate())
  const dow = spec.daysOfWeek.has(date.getDay())
  if (spec.domRestricted && spec.dowRestricted)
    return dom || dow
  return dom && dow
}

/** Whether this minute is one the expression selects (seconds ignored). */
export function cronDueAt(spec: CronSpec, date: Date): boolean {
  return spec.minutes.has(date.getMinutes())
    && spec.hours.has(date.getHours())
    && spec.months.has(date.getMonth() + 1)
    && dayMatches(spec, date)
}

const UNIT_MS = { minute: 60_000, hour: 3_600_000, day: 86_400_000, month: 86_400_000 } as const

/**
 * The next local minute/hour/day/month boundary that could match, **strictly forwards in real time**:
 * across a DST fold local arithmetic can step backwards, so such a step becomes one real unit instead.
 */
function advance(candidate: Date, unit: 'minute' | 'hour' | 'day' | 'month'): Date {
  const before = candidate.getTime()
  const next = new Date(before)
  switch (unit) {
    case 'minute':
      next.setMinutes(next.getMinutes() + 1, 0, 0)
      break
    case 'hour':
      next.setHours(next.getHours() + 1, 0, 0, 0)
      break
    case 'day':
      next.setHours(0, 0, 0, 0)
      next.setDate(next.getDate() + 1)
      break
    case 'month':
      next.setHours(0, 0, 0, 0)
      next.setDate(1)
      next.setMonth(next.getMonth() + 1)
      break
  }
  return next.getTime() > before ? next : new Date(before + UNIT_MS[unit])
}

/** The **first** real instant of this wall-clock minute: a minute repeated by a DST fold is one occurrence. */
function firstInstantOfMinute(when: Date): number {
  const fields = localFields(when)
  let earliest = when.getTime()
  // Every tz database shift is at most two hours (`Antarctica/Troll`), so a three-hour window covers it.
  for (let back = 60_000; back <= 3 * 3_600_000; back += 60_000) {
    const earlier = new Date(when.getTime() - back)
    if (localFields(earlier) === fields)
      earliest = earlier.getTime()
  }
  return earliest
}

function localFields(date: Date): string {
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}-${date.getHours()}-${date.getMinutes()}`
}

/**
 * Eight years, not four: from 2096-03-01 the next 29 February is seven years out. `null` means "not
 * within this limit", not "never".
 */
const SEARCH_LIMIT_MS = 8 * 366 * 24 * 60 * 60 * 1000

/**
 * `previousCronRun`'s minute-by-minute scan: a year, since every repeating schedule repeats within one
 * and this runs on the loop that drives health probes. A leap-day expression can therefore be `null` here.
 */
const LOOK_BACK_MS = 366 * 24 * 60 * 60 * 1000

/**
 * The first minute strictly after `from` (the caller has handled `from`) that the expression selects,
 * or `null` when it names a day that cannot occur. Jumps by whole units, so it costs few steps.
 */
export function nextCronRun(spec: CronSpec, from: Date = new Date()): number | null {
  const limit = from.getTime() + SEARCH_LIMIT_MS
  let candidate = advance(from, 'minute')
  while (candidate.getTime() <= limit) {
    if (!spec.months.has(candidate.getMonth() + 1)) {
      candidate = advance(candidate, 'month')
      continue
    }
    if (!dayMatches(spec, candidate)) {
      candidate = advance(candidate, 'day')
      continue
    }
    if (!spec.hours.has(candidate.getHours())) {
      candidate = advance(candidate, 'hour')
      continue
    }
    if (!spec.minutes.has(candidate.getMinutes())) {
      candidate = advance(candidate, 'minute')
      continue
    }
    const at = firstInstantOfMinute(candidate)
    // The earlier instant of a repeated minute can be before `from`: that occurrence is the caller's.
    if (at <= from.getTime()) {
      candidate = advance(candidate, 'minute')
      continue
    }
    return at
  }
  return null
}

/** The next `count` occurrences after `from`, fewer when the expression runs out within the search limit. */
export function nextCronRuns(spec: CronSpec, from: Date, count: number): number[] {
  const runs: number[] = []
  let cursor = from
  while (runs.length < count) {
    const next = nextCronRun(spec, cursor)
    if (next === null)
      break
    runs.push(next)
    cursor = new Date(next)
  }
  return runs
}

/** The last minute at or before `at` that the expression selects, or `null`: "which occurrence is due now". */
export function previousCronRun(spec: CronSpec, at: Date = new Date()): number | null {
  const floor = at.getTime() - LOOK_BACK_MS
  // Truncated in absolute time: `setSeconds(0, 0)` re-resolves an ambiguous local time an hour back.
  let candidate = new Date(Math.floor(at.getTime() / 60_000) * 60_000)

  while (candidate.getTime() >= floor) {
    if (cronDueAt(spec, candidate))
      // The earlier of two identical wall minutes: a DST fold's repeated minute is one occurrence.
      return firstInstantOfMinute(candidate)

    // One **real** minute back: local field arithmetic is not monotonic across a DST fold.
    candidate = new Date(candidate.getTime() - 60_000)
  }
  return null
}

/** A schedule as a descriptor; each UI words it in its own language (`src/shared` has no i18n). */
export type CronSummary
  = | { kind: 'custom' }
  /** An every-n-minutes step with every other field wild. */
    | { kind: 'everyMinutes', minutes: number }
  /** `m * * * *`. */
    | { kind: 'hourly', minute: number }
  /** `m h * * *`. */
    | { kind: 'daily', hour: number, minute: number }
  /** `m h * * w[,w…]`. */
    | { kind: 'weekly', days: number[], hour: number, minute: number }
  /** `m h d * *`. */
    | { kind: 'monthly', day: number, hour: number, minute: number }

const ALL_MINUTES = 60
const ALL_HOURS = 24
const ALL_DAYS = 31
const ALL_MONTHS = 12
const ALL_WEEKDAYS = 7

function single(set: Set<number>): number | null {
  return set.size === 1 ? [...set][0]! : null
}

/** The step of an arithmetic set starting at `start` and running to the field's end, or null. */
function stepOf(set: Set<number>, start: number, size: number): number | null {
  const sorted = [...set].sort((a, b) => a - b)
  if (sorted.length < 2 || sorted[0] !== start)
    return null
  const step = sorted[1]! - sorted[0]!
  if (step < 1)
    return null
  for (const [index, value] of sorted.entries()) {
    if (value !== start + index * step)
      return null
  }
  // It must reach the end of the field too: `0-58` is arithmetic but not "every n minutes".
  return sorted[sorted.length - 1]! + step >= size ? step : null
}

/** Falls back to `custom` rather than approximating. */
export function cronSummary(spec: CronSpec): CronSummary {
  const minute = single(spec.minutes)
  const hour = single(spec.hours)
  const day = single(spec.daysOfMonth)
  const everyMinute = stepOf(spec.minutes, 0, ALL_MINUTES)
  const monthWide = spec.months.size === ALL_MONTHS
  const hourWide = spec.hours.size === ALL_HOURS
  // Wide means the **set covers the field**, however it was spelled (`0-6` is every weekday).
  const dayWide = spec.daysOfMonth.size === ALL_DAYS
  const weekdayWide = spec.daysOfWeek.size === ALL_WEEKDAYS

  if (everyMinute !== null && hourWide && dayWide && weekdayWide && monthWide)
    return { kind: 'everyMinutes', minutes: everyMinute }
  if (minute !== null && hourWide && dayWide && weekdayWide && monthWide)
    return { kind: 'hourly', minute }
  if (minute === null && spec.minutes.size === ALL_MINUTES && hourWide && dayWide && weekdayWide && monthWide)
    return { kind: 'everyMinutes', minutes: 1 }
  if (minute !== null && hour !== null && dayWide && weekdayWide && monthWide)
    return { kind: 'daily', hour, minute }
  if (minute !== null && hour !== null && dayWide && !weekdayWide && spec.daysOfWeek.size > 0 && monthWide)
    return { kind: 'weekly', days: [...spec.daysOfWeek].sort((a, b) => a - b), hour, minute }
  if (minute !== null && hour !== null && day !== null && !dayWide && weekdayWide && monthWide)
    return { kind: 'monthly', day, hour, minute }
  return { kind: 'custom' }
}

export function cronClock(hour: number, minute: number): string {
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`
}
