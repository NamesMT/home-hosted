/** How a health probe's latency sits; fixed thresholds, since `healthSchema` has no latency field. */

/** Milliseconds. */
export const PROBE_WARN_MS = 300
export const PROBE_DANGER_MS = 1000

/** `unknown` is an absent reading (stopped, or not probed yet), never `ok`. */
export type ProbeBand = 'unknown' | 'ok' | 'warn' | 'danger'

export function probeBand(responseMs: number | null | undefined): ProbeBand {
  if (responseMs === null || responseMs === undefined || !Number.isFinite(responseMs))
    return 'unknown'
  if (responseMs >= PROBE_DANGER_MS)
    return 'danger'
  if (responseMs >= PROBE_WARN_MS)
    return 'warn'
  return 'ok'
}
