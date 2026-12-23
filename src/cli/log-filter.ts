/** Which lines `logs` and `job log` print: the flags, checked, and the test each line has to pass. */

import { stripVTControlCharacters } from 'node:util'

const STREAMS = ['stdout', 'stderr', 'system']
const UNIT_MS = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 } as const

export interface LogFilter {
  /** Lower case. */
  search?: string
  stream?: string
  /** Epoch milliseconds, inclusive. */
  since?: number
}

/** One stored line; a panel console line, or a row that does not parse, is only its text. */
export interface LogRow {
  text: string
  stream?: string
  ts?: number
}

export function parseSearch(raw: string | undefined): { search?: string } | { error: string } {
  if (raw === undefined)
    return {}
  const search = raw.trim().toLowerCase()
  return search.length === 0 ? { error: '--search needs some text' } : { search }
}

/** `30m`, `2h`, `3d` before `now`, or an ISO date; one without an offset is this machine's time. */
export function parseSince(raw: string, now: number): { since: number } | { error: string } {
  const value = raw.trim()
  const error = `--since takes an age like 30m, 2h or 3d, or an ISO date — got "${raw}"`
  const age = /^(\d{1,9})([smhd])$/.exec(value)
  if (age !== null)
    return { since: now - Number(age[1]) * UNIT_MS[age[2] as keyof typeof UNIT_MS] }

  const date = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?)(Z|[+-]\d{2}:\d{2})?)?$/i.exec(value)
  if (date === null)
    return { error }
  const [, day, time = '00:00', zone = ''] = date
  // `Date` rolls 02-30 over into March instead of refusing it.
  const midnight = Date.parse(`${day}T00:00:00Z`)
  if (Number.isNaN(midnight) || new Date(midnight).toISOString().slice(0, 10) !== day)
    return { error }
  const since = Date.parse(`${day}T${time}${zone.toUpperCase()}`)
  return Number.isNaN(since) ? { error } : { since }
}

export function parseLogFilter(input: { search?: string, stream?: string, since?: string }, now = Date.now()): LogFilter | { error: string } {
  const search = parseSearch(input.search)
  if ('error' in search)
    return search
  const filter: LogFilter = search
  if (input.stream !== undefined) {
    const stream = input.stream.trim().toLowerCase()
    if (!STREAMS.includes(stream))
      return { error: `--stream takes ${STREAMS.join(', ')} — got "${input.stream}"` }
    filter.stream = stream
  }
  if (input.since !== undefined) {
    const since = parseSince(input.since, now)
    if ('error' in since)
      return since
    filter.since = since.since
  }
  return filter
}

/** A row with no stream or time cannot be placed by one, so such a filter leaves it out. */
export function matchesLog(row: LogRow, filter: LogFilter): boolean {
  return (filter.stream === undefined || row.stream === filter.stream)
    && (filter.since === undefined || (row.ts !== undefined && row.ts >= filter.since))
    && (filter.search === undefined || stripVTControlCharacters(row.text).toLowerCase().includes(filter.search))
}
