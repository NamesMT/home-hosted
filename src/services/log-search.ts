import type { LogLine, LogMatch } from '#src/shared/contracts'
import { stripVTControlCharacters } from 'node:util'

/** Which stored lines to keep: for one log, and for every log at once. */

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

/** A row with no stream or time cannot be placed by one, so such a filter leaves it out. */
export function matchesLog(row: LogRow, filter: LogFilter): boolean {
  return (filter.stream === undefined || row.stream === filter.stream)
    && (filter.since === undefined || (row.ts !== undefined && row.ts >= filter.since))
    && (filter.search === undefined || stripVTControlCharacters(row.text).toLowerCase().includes(filter.search))
}

/** One server's or job's log. */
export interface LogSource {
  workspaceId: string
  kind: 'server' | 'job'
  id: string
  read: (lines: number) => Promise<LogLine[]>
}

/**
 * The newest `limit` matching lines of every source, oldest first. Reads the last `depth` lines of each,
 * one log at a time, so many long logs are never in memory together.
 */
export async function searchLogs(sources: Iterable<LogSource>, filter: LogFilter, { limit, depth }: { limit: number, depth: number }): Promise<{ matched: number, lines: LogMatch[] }> {
  let matched = 0
  let kept: LogMatch[] = []
  for (const { workspaceId, kind, id, read } of sources) {
    const found = (await read(depth)).filter(line => matchesLog(line, filter))
    matched += found.length
    kept = [...kept, ...found.slice(-limit).map(line => ({ workspaceId, kind, id, ...line }))].sort((a, b) => a.ts - b.ts).slice(-limit)
  }
  return { matched, lines: kept }
}
