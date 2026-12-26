import type { ChildProcess } from 'node:child_process'
import type { DockerMetrics } from '#src/providers/docker'
import type { ProcessSampler } from '#src/providers/proc'
import type { Entry, StartResult, SupervisorContext } from '#src/services/supervisor/entry'
import type { HealthState, ProcessResources } from '#src/shared/contracts'
import { displayHost } from '#src/helpers/bind'
import { probeHealth } from '#src/providers/health-check'
import { delay } from '#src/services/supervisor/entry'
import { portAccepts } from '#src/services/supervisor/port-preflight'

const PORT_STATE_INTERVAL_MS = 10000
const RESOURCE_SAMPLE_INTERVAL_MS = 5000

export interface HealthContext extends SupervisorContext {
  isDisposed: () => boolean
  /** Starts a restart without waiting for it: the tick must not hold every entry for one stop grace. */
  restartInBackground: (id: string) => void
  stopEntry: (entry: Entry) => Promise<StartResult>
}

/** Sets the health state; anything other than `unhealthy` ends the streak with it. */
export function setHealth(entry: Entry, health: HealthState): void {
  entry.health = health
  if (health !== 'unhealthy')
    endHealthStreak(entry)
}

/** Forgets the streak without deciding the verdict: a refused stop keeps its `conflict` outcome. */
export function endHealthStreak(entry: Entry): void {
  entry.healthFailures = 0
  entry.unhealthySince = null
}

/** The health of an entry nothing is probing: `disabled` with the probe off, else `unknown`. */
export function resetHealth(entry: Entry): void {
  setHealth(entry, entry.config.health.enabled ? 'unknown' : 'disabled')
}

/** Drops the readings one process produced; every path that ends a run calls this (an adopted one has no exit event). */
export function endProcessReadings(entry: Entry): void {
  entry.runToken += 1
  entry.pid = null
  // The old listener is not evidence of a conflict. Probe again next tick, even while stopped.
  entry.portState = 'unknown'
  entry.lastOccupancyProbeAt = 0
  // Nothing runs, so nothing is stale: `restartRequired` describes a live process, not a config.
  entry.startedFrom = null
  entry.adopted = false
  entry.runPersistent = null
  entry.nannyPid = null
  entry.responseMs = null
  entry.resources = null
  entry.resourcesFromContainers = false
}

/** Loopback first, then the configured address, so a custom bind is still probed. */
function probeHosts(entry: Entry): string[] {
  const primary = '127.0.0.1'
  const configured = displayHost(entry.config.bind)
  return configured === primary ? [primary] : [primary, configured]
}

async function probeEntryHealth(entry: Entry): Promise<{ healthy: boolean, ms: number, detail: string }> {
  const { port, health } = entry.config
  if (port === null)
    return { healthy: true, ms: 0, detail: 'no port configured' }

  return probeHealth({
    mode: health.mode,
    hosts: probeHosts(entry),
    port,
    timeoutMs: health.timeoutMs,
    http: health.http,
  })
}

/** Announces a force restart's outcome once, the first moment the entry is serving again. */
function settleRestart(ctx: SupervisorContext, entry: Entry, detail: string): void {
  const pending = entry.pendingRestart
  if (pending === null)
    return
  entry.pendingRestart = null
  // The cause is repeated: chat messages arrive out of order, and "back up" alone says not from what.
  const message = `after ${pending.cause}: ${detail}`
  ctx.log(entry, 'system', `restarted, and it is serving again — ${message}`)
  ctx.notify(entry, 'restart-ok', message)
}

/** Resolves on the child's `'spawn'` event, or immediately when it has already spawned. */
function whenSpawned(child: ChildProcess): Promise<void> {
  // With pipes or fds Node assigns `pid` and then emits `'spawn'`; the entry must not claim a process it does not have yet.
  if (child.pid !== undefined) {
    return new Promise<void>((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null) {
        resolve()
        return
      }
      child.once('spawn', () => resolve())
      // A failed spawn never emits `'spawn'`, only `'error'`; whoever is listening records it.
      child.once('error', () => resolve())
      child.once('exit', () => resolve())
    })
  }
  return Promise.resolve()
}

/** Moves a freshly spawned child from `starting` to `running` once its port answers (or times out). */
export async function awaitReadiness(ctx: HealthContext, entry: Entry, child: ChildProcess): Promise<void> {
  const { port, health } = entry.config

  if (port === null) {
    // No port to poll, so readiness is "the process exists" — not the moment `spawn` returned: a bad
    // command fails asynchronously with `ENOENT`. Wait for `'spawn'`.
    await whenSpawned(child)
    // Overtaken while waiting (a stop, a restart, an exit): the run this waited for is not current.
    if (entry.child !== child || entry.status !== 'starting')
      return
    // A failed spawn has no pid; its `error` listener records the crash.
    if (entry.pid === null)
      return
    entry.status = 'running'
    setHealth(entry, health.enabled ? 'unknown' : 'disabled')
    ctx.log(entry, 'system', 'running (no port configured; readiness assumed on spawn)')
    settleRestart(ctx, entry, 'it spawned and is running')
    ctx.publishServer(entry)
    return
  }

  const deadline = Date.now() + health.startTimeoutMs
  while (Date.now() < deadline) {
    if (entry.child !== child || entry.status !== 'starting' || ctx.isDisposed())
      return
    const accepting = await portAccepts(entry, port, Math.min(health.timeoutMs, 1000))
    if (entry.child !== child || entry.status !== 'starting' || ctx.isDisposed())
      return
    if (accepting) {
      entry.portState = 'in-use'
      // In `http` mode an accept is only half a probe (the server may answer 500), so health stays
      // `unknown` and the restart outcome waits for the first real probe.
      setHealth(entry, !health.enabled ? 'disabled' : health.mode === 'http' ? 'unknown' : 'healthy')
      entry.status = 'running'
      entry.lastProbeAt = 0
      ctx.log(entry, 'system', `accepting connections on port ${port}`)
      if (health.mode !== 'http')
        settleRestart(ctx, entry, `accepting connections on port ${port}`)
      ctx.publishServer(entry)
      return
    }
    await delay(300)
  }

  if (entry.child === child && entry.status === 'starting') {
    entry.status = 'running'
    const detail = `no connection on port ${port} after ${health.startTimeoutMs}ms`
    ctx.log(entry, 'system', `${detail} — supervising anyway`)
    if (health.enabled) {
      // The whole start window failed: a full streak, with the probe's verdict, history event and notification.
      entry.healthFailures = Math.max(entry.healthFailures, health.unhealthyThreshold)
      enterUnhealthy(ctx, entry, detail, Date.now())
    }
    else {
      setHealth(entry, 'disabled')
    }
    ctx.publishServer(entry)
  }
}

/** Opens an unhealthy streak once: the log line, the history event and the notification. */
function enterUnhealthy(ctx: SupervisorContext, entry: Entry, detail: string, now: number): void {
  if (entry.unhealthySince === null) {
    entry.unhealthySince = now
    ctx.log(entry, 'system', `unhealthy: ${detail} (${entry.healthFailures} failed probes) — warning only`)
    ctx.options.history.record(entry.config.id, { type: 'unhealthy', detail })
    ctx.notify(entry, 'unhealthy', detail)
  }
  setHealth(entry, 'unhealthy')
}

/** Port occupancy on its own slow cadence, then one health probe when it is due. */
export async function probeEntry(ctx: SupervisorContext, entry: Entry, now: number): Promise<void> {
  const { port, health } = entry.config
  if (port === null || entry.probing)
    return

  entry.probing = true
  try {
    // Occupancy is shown even while stopped, so it is not gated on the health probe's timer.
    if (now - entry.lastOccupancyProbeAt >= PORT_STATE_INTERVAL_MS) {
      const occupancyToken = entry.runToken
      entry.lastOccupancyProbeAt = now
      const accepting = await portAccepts(entry, port, health.timeoutMs)
      // A probe answers only for the run it started in, or it writes onto the next run's port state.
      if (entry.runToken === occupancyToken && entry.config.port === port)
        entry.portState = accepting ? 'in-use' : 'free'
    }

    if (entry.status !== 'running' || !health.enabled)
      return
    if (now - entry.lastProbeAt < health.intervalMs)
      return

    const token = entry.runToken
    const probe = await probeEntryHealth(entry)
    // The run it measured ended while it was out (a stop, a restart, an exit): not this run's verdict.
    if (entry.runToken !== token || entry.status !== 'running')
      return
    entry.lastProbeAt = now
    entry.responseMs = probe.ms
    entry.portState = probe.healthy ? 'in-use' : entry.portState

    if (probe.healthy) {
      if (entry.health === 'unhealthy') {
        ctx.log(entry, 'system', `${probe.detail} — healthy again (${probe.ms}ms)`)
        ctx.options.history.record(entry.config.id, { type: 'recovered', detail: probe.detail })
        ctx.notify(entry, 'recovered', probe.detail)
      }
      settleRestart(ctx, entry, `${probe.detail} (${probe.ms}ms)`)
      setHealth(entry, 'healthy')
      // The budget refills after `restart.resetAfterMs` of uptime, not on one healthy probe.
      const servedForMs = entry.startedAt === null ? 0 : Date.now() - entry.startedAt
      if (entry.healthRestarts > 0 && servedForMs >= entry.config.restart.resetAfterMs) {
        entry.healthRestarts = 0
        ctx.persist(entry)
      }
      return
    }

    entry.healthFailures += 1
    if (entry.healthFailures >= health.unhealthyThreshold)
      enterUnhealthy(ctx, entry, probe.detail, now)
  }
  finally {
    entry.probing = false
  }
}

/**
 * Samples every live server; a docker-backed entry is measured through its containers, falling back to the tree.
 * `onSample` hears each new reading of what the entry really runs, once.
 */
export async function sampleResources(entries: Iterable<Entry>, sampler: ProcessSampler, docker: DockerMetrics, now: number, onSample?: (entry: Entry, resources: ProcessResources) => void): Promise<void> {
  const live = [...entries].filter(entry => entry.pid !== null && (entry.child !== null || entry.adopted))
  const due = live.filter(entry => now - entry.resourcesSampledAt >= RESOURCE_SAMPLE_INTERVAL_MS)
  if (due.length === 0)
    return

  for (const entry of due) entry.resourcesSampledAt = now

  // Every live stack, not only the due ones: the cache answers for the set it was refreshed with.
  const composeTargets = live.flatMap(entry => entry.compose === null ? [] : [entry.compose])
  // Once per sample: the class batches every container into one `docker stats` call.
  const containerReadings = docker.readings(composeTargets, now)

  // The run each sample is for: a stop or restart that lands while the scan is out must win.
  const runs = new Map(due.map(entry => [entry, { token: entry.runToken, pid: entry.pid }]))
  try {
    const nannies = new Set(due.filter(entry => entry.pid === entry.nannyPid).map(entry => entry.pid!))
    const samples = await sampler.sampleMany(due.map(entry => entry.pid!), Date.now(), nannies)
    for (const entry of due) {
      const run = runs.get(entry)!
      if (entry.runToken !== run.token || entry.pid !== run.pid)
        continue
      const summed = entry.compose === null ? undefined : containerReadings.get(entry.compose.key)
      entry.resources = summed === undefined
        ? samples.get(run.pid!) ?? null
        : { cpuPercent: summed.cpuPercent, rssBytes: summed.rssBytes, processes: summed.processes, sampledAt: now }
      entry.resourcesFromContainers = summed !== undefined
      // Until `docker stats` answers, a compose entry's reading is its wrapper's tree, not the stack. An
      // entry removed during the scan is not heard: its history has just been ended.
      if (entry.resources !== null && !entry.removed && (entry.compose === null || summed !== undefined))
        onSample?.(entry, entry.resources)
    }
  }
  catch {
    // Sampling is best effort; a missing /proc must not break supervision.
  }
}

/** The memory ceiling, on whatever the sample carries; an adopted successor is held to it too. */
export function enforceMemoryLimit(ctx: HealthContext, entry: Entry): boolean {
  const limit = entry.config.resources.maxRssBytes
  const rss = entry.resources?.rssBytes ?? null
  const live = entry.child !== null || (entry.adopted && entry.pid !== null)
  if (limit <= 0 || rss === null || !live || entry.status !== 'running' || rss <= limit)
    return false
  // Until `docker stats` answers, a compose entry's reading is the wrapper's tree, not its containers.
  if (entry.compose !== null && !entry.resourcesFromContainers)
    return false

  const measured = entry.compose === null ? 'process tree' : 'containers'
  const detail = `${measured} use ${Math.round(rss / 1024 / 1024)}MB, over the ${Math.round(limit / 1024 / 1024)}MB limit`
  ctx.log(entry, 'system', `${detail} — restarting`)
  ctx.options.history.record(entry.config.id, { type: 'forced-restart', detail })
  ctx.notify(entry, 'rss', detail)
  entry.pendingRestart = { cause: 'exceeding its memory limit' }
  ctx.restartInBackground(entry.config.id)
  return true
}

function unhealthyTooLong(entry: Entry, now: number): boolean {
  const { port, health } = entry.config
  if (port === null || entry.status !== 'running' || entry.health !== 'unhealthy')
    return false
  // A deploy is about to replace it, or is watching it to decide whether to undo.
  if (entry.deploying)
    return false
  // With the probe off nothing measures health, so there is nothing to restart over.
  if (!health.enabled || entry.unhealthySince === null || health.forceRestartAfterMs <= 0)
    return false
  return now - entry.unhealthySince >= health.forceRestartAfterMs
}

/** Unhealthy for longer than `forceRestartAfterMs`; spends one unit of the health budget when it says yes. */
export function shouldForceRestart(ctx: SupervisorContext, entry: Entry, now: number): boolean {
  const { health, restart } = entry.config
  if (!unhealthyTooLong(entry, now))
    return false

  // Same budget as crashes, separate counter. A spent budget is the tick's `healthBudgetSpent` stop.
  if (!restart.enabled || entry.healthRestarts >= restart.maxRetries)
    return false

  entry.healthRestarts += 1
  ctx.persist(entry)
  ctx.log(entry, 'system', `unhealthy for ${health.forceRestartAfterMs}ms — forcing a restart (${entry.healthRestarts}/${restart.maxRetries})`)
  ctx.options.history.record(entry.config.id, { type: 'forced-restart', detail: `health check stayed unhealthy` })
  ctx.notify(entry, 'forced-restart', `unhealthy for ${Math.round(health.forceRestartAfterMs / 1000)}s`)
  // The restart resets health, so this is the only place that remembers an outcome is owed.
  entry.pendingRestart = { cause: 'staying unhealthy through its health check' }
  return true
}

/** Whether this entry stayed unhealthy past `forceRestartAfterMs` with its health budget spent, so the tick should stop it. */
export function healthBudgetSpent(entry: Entry, now: number): boolean {
  const { restart } = entry.config
  if (!unhealthyTooLong(entry, now))
    return false
  return !restart.enabled || entry.healthRestarts >= restart.maxRetries
}

/** Stops an entry whose health budget is spent; the reason stays on `lastError`. */
export async function giveUpOnHealth(ctx: HealthContext, entry: Entry): Promise<void> {
  const budgetEnabled = entry.config.restart.enabled
  const detail = budgetEnabled
    ? `stopped after ${entry.config.restart.maxRetries} health restarts (the health check kept failing)`
    : 'stopped because health restarts are disabled and the health check is failing'

  entry.pendingRestart = null
  entry.healthRestarts = 0
  entry.stoppedByPanel = true
  ctx.log(entry, 'system', detail)
  ctx.options.history.record(entry.config.id, { type: 'crash', detail })
  ctx.notify(entry, 'crash', detail)
  await ctx.stopEntry(entry)
  // After the stop, which clears `lastError` on the stopped path.
  if (!entry.removed) {
    entry.lastError = detail
    ctx.publishServer(entry)
  }
}
