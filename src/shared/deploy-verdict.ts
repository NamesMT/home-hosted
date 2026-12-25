/** Whether the process a deploy started is up: the one rule for the panel's undo and the CLI's wait. */

/** With no port, how long a process must stay up to count as started. */
export const START_SETTLE_MS = 1000
/** Past the entry's own readiness timeout, so the panel's verdict lands before a wait gives up. */
export const READY_SLACK_MS = 2000

/** Only the fields read here, loose because an older panel may answer. */
export interface DeployedView {
  status?: string
  health?: string
  startedAt?: number | null
  portState?: string
  lastError?: string | null
  config?: {
    port?: number | null
    health?: { enabled?: boolean, mode?: string, startTimeoutMs?: number, intervalMs?: number, timeoutMs?: number, unhealthyThreshold?: number }
  }
}

export interface DeployGoal {
  /** Whether a health check decides; without one its port must answer, or it must stay up. */
  checked: boolean
  port: number | null
  readyMs: number
  /** The longest it takes to know. */
  limitMs: number
}

export function deployGoal(config: DeployedView['config']): DeployGoal {
  const health = config?.health
  const port = typeof config?.port === 'number' ? config.port : null
  const checked = port !== null && health?.enabled !== false
  const readyMs = port !== null ? health?.startTimeoutMs ?? 20_000 : START_SETTLE_MS
  // An http check starts once the port answers, and takes this long to call it unhealthy.
  const probesMs = checked && health?.mode === 'http' ? (health.unhealthyThreshold ?? 3) * ((health.intervalMs ?? 0) + (health.timeoutMs ?? 0)) : 0
  return { checked, port, readyMs, limitMs: readyMs + probesMs + READY_SLACK_MS }
}

/**
 * The verdict on the run that began at `startedAt`, `waited` ms after the watch began: up, why not, or
 * `null` while it is undecided. Stricter than a start: a crash the panel already retries ends it.
 */
export function deployVerdict(view: DeployedView, startedAt: number, waited: number): { error?: string } | null {
  const { checked, port, readyMs, limitMs } = deployGoal(view.config)
  // First: a stop leaves the old run's `startedAt` behind.
  if (view.status === 'stopped' || view.status === 'stopping')
    return { error: view.lastError || 'it was stopped during the wait' }
  if (view.status === 'crashed' || view.status === 'backoff' || view.status === 'conflict')
    return { error: view.lastError || `status is ${view.status}` }
  if (view.startedAt !== startedAt)
    return { error: 'the new process ended and another one was started' }
  if (view.status === 'running') {
    // The panel calls an unchecked entry `running` once its start window is over, answering or not.
    if (checked ? view.health === 'healthy' : port !== null ? view.portState === 'in-use' : waited >= START_SETTLE_MS)
      return {}
    // A slow boot can fail its first checks, so the verdict counts once its start window is over.
    if (view.health === 'unhealthy' && waited >= readyMs)
      return { error: `it is running but unhealthy after ${Math.round(waited / 1000)}s` }
  }
  if (waited >= limitMs)
    return { error: `${checked || port === null ? 'it is not healthy' : `nothing answered on port ${port}`} after ${Math.round(waited / 1000)}s` }
  return null
}
