import type { HealthState, ServerStatus } from './contracts'

/**
 * Whether one entry is a problem someone has to look at — the one answer for `/healthz` and every
 * UI count. A deliberate stop is fine; `stoppedByPanel` is not, since the panel gave up on it.
 */
export interface AttentionSource {
  status: ServerStatus
  health?: HealthState
  /** Optional so a newer UI reading an older panel's frame still parses it. */
  stoppedByPanel?: boolean
}

export function needsAttention(server: AttentionSource): boolean {
  if (server.status === 'crashed' || server.status === 'conflict')
    return true
  if (server.stoppedByPanel === true)
    return true
  // `running` is load-bearing: `health` keeps its last value through a stop.
  return server.status === 'running' && server.health === 'unhealthy'
}
