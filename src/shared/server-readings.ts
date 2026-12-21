import type { ProcessPart, ServerStatus } from './contracts'

/**
 * The measurements of one run, read as *now*: an entry that is not running has none, not stale ones.
 * Gated on `status` rather than the fields' presence, because an older panel may still send them.
 * `portState` is not here: port occupancy outlives the process.
 */
export interface LiveReadings {
  /** Milliseconds. */
  responseMs: number | null
  cpuPercent: number | null
  rssBytes: number | null
  processes: number | null
}

/** Structural rather than `ServerView`, so `noc-console`'s looser decoded rows fit without a cast. */
export interface ReadingSource {
  status: ServerStatus
  responseMs?: number | null
  resources?: {
    cpuPercent?: number | null
    rssBytes?: number | null
    processes?: number | null
    application?: ProcessPart
    nanny?: ProcessPart
  } | null
}

export function liveProcessParts(server: ReadingSource): Array<ProcessPart & { role: 'application' | 'nanny' }> {
  const { application, nanny } = server.resources ?? {}
  if (server.status !== 'running' || !application || !nanny)
    return []
  return [{ ...application, role: 'application' }, { ...nanny, role: 'nanny' }]
}

const NOTHING_RUNNING: LiveReadings = { responseMs: null, cpuPercent: null, rssBytes: null, processes: null }

/** The live readings of one entry, absent rather than stale once its process is gone. */
export function liveReadings(server: ReadingSource): LiveReadings {
  if (server.status !== 'running')
    return NOTHING_RUNNING
  return {
    responseMs: server.responseMs ?? null,
    cpuPercent: server.resources?.cpuPercent ?? null,
    rssBytes: server.resources?.rssBytes ?? null,
    processes: server.resources?.processes ?? null,
  }
}

/**
 * A reading summed across entries. One member without a sample makes the total `null`, never the
 * others' sum; an empty list is a genuine `0`.
 */
export function sumReadings(servers: ReadingSource[], field: keyof LiveReadings): number | null {
  let total = 0
  for (const server of servers) {
    const value = liveReadings(server)[field]
    if (typeof value !== 'number')
      return null
    total += value
  }
  return total
}
