import { describe, expect, it } from 'vitest'
import { parseLogFilter, parseSince } from '#src/cli/log-filter'
import { matchesLog } from '#src/services/log-search'

const NOW = Date.UTC(2026, 5, 15, 12)

describe('parseSince', () => {
  it('counts an age back from now', () => {
    expect(parseSince('45s', NOW)).toEqual({ since: NOW - 45_000 })
    expect(parseSince(' 30m ', NOW)).toEqual({ since: NOW - 30 * 60_000 })
    expect(parseSince('2h', NOW)).toEqual({ since: NOW - 2 * 3_600_000 })
    expect(parseSince('3d', NOW)).toEqual({ since: NOW - 3 * 86_400_000 })
  })

  it('reads an ISO date in this machine\'s time unless it says otherwise', () => {
    expect(parseSince('2026-06-15T10:00:00Z', NOW)).toEqual({ since: Date.UTC(2026, 5, 15, 10) })
    expect(parseSince('2026-06-15T10:00+02:00', NOW)).toEqual({ since: Date.UTC(2026, 5, 15, 8) })
    // The shape `--timestamps` prints, so a time can be copied back.
    expect(parseSince('2026-06-15 10:00:30', NOW)).toEqual({ since: new Date(2026, 5, 15, 10, 0, 30).getTime() })
    // `Date` alone reads a bare date as UTC.
    expect(parseSince('2026-06-15', NOW)).toEqual({ since: new Date(2026, 5, 15).getTime() })
  })

  it('refuses what it would have to guess at', () => {
    for (const raw of ['', '30', '-5m', '1.5h', '2 h', 'yesterday', '2026-02-30', '2026-13-01', '2026-06-15T25:00', '06/15/2026'])
      expect(parseSince(raw, NOW), raw).toHaveProperty('error')
  })
})

describe('parseLogFilter', () => {
  it('refuses an empty search and an unknown stream', () => {
    expect(parseLogFilter({ search: ' ' })).toHaveProperty('error')
    expect(parseLogFilter({ stream: 'stdin' })).toHaveProperty('error')
    expect(parseLogFilter({ stream: '' })).toHaveProperty('error')
    expect(parseLogFilter({})).toEqual({})
  })
})

describe('matchesLog', () => {
  it('needs every filter to match', () => {
    const row = { text: 'Listen FAILED', stream: 'stderr', ts: 100 }
    expect(matchesLog(row, parseLogFilter({ search: ' failed ', stream: 'STDERR' }) as object)).toBe(true)
    expect(matchesLog(row, { search: 'failed', stream: 'stdout' })).toBe(false)
    expect(matchesLog(row, { since: 100 })).toBe(true)
    expect(matchesLog(row, { since: 101 })).toBe(false)
  })

  it('looks through colour codes', () => {
    expect(matchesLog({ text: '\u001B[31mERROR\u001B[0m: boom' }, { search: 'error: b' })).toBe(true)
  })

  it('leaves out a line whose stream or time is unknown', () => {
    expect(matchesLog({ text: 'raw' }, { search: 'raw' })).toBe(true)
    expect(matchesLog({ text: 'raw' }, { stream: 'stdout' })).toBe(false)
    expect(matchesLog({ text: 'raw' }, { since: 0 })).toBe(false)
  })
})
