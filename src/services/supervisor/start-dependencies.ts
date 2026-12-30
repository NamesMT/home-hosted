import type { Entry, StartResult, SupervisorContext } from '#src/services/supervisor/entry'
import type { ServerConfig } from '#src/shared/contracts'
import { logger } from '#src/helpers/logger'
import { dependenciesOf } from '#src/services/dependencies'
import { delay, statusOf } from '#src/services/supervisor/entry'

export interface DependencyContext extends Pick<SupervisorContext, 'log'> {
  entry: (id: string) => Entry | undefined
  servers: () => ServerConfig[]
  start: (id: string) => Promise<StartResult>
}

/**
 * Starts this server's dependencies and waits until they are ready. Returns the id of one that cannot
 * start, or `null`; an up-but-unhealthy dependency is logged `starting anyway` rather than blocking.
 */
export async function startDependencies(ctx: DependencyContext, entry: Entry, current: () => boolean, requireRunning = false): Promise<string | null> {
  if (entry.config.dependsOn.length === 0)
    return null

  for (const dependency of dependenciesOf(entry.config, ctx.servers())) {
    if (!current())
      return null
    const target = ctx.entry(dependency.id)
    // A disabled dependency will never come up: refuse rather than wait out a start timeout.
    if (!target)
      continue
    if (!dependency.enabled)
      return dependency.id
    // A cycle: the dependency is mid-start and waiting on this entry, so waiting on it here is each
    // waiting out the other's whole start timeout. The one already waiting gets its answer from us.
    if ((target.starting || target.status === 'starting')
      && dependenciesOf(target.config, ctx.servers()).some(back => back.id === entry.config.id)) {
      ctx.log(entry, 'system', `dependency "${dependency.id}" is starting and depends on this server — not waiting for it`)
      continue
    }

    // Start it only when it is not already on its way up, but always wait for readiness.
    if (target.status !== 'running' && target.child === null) {
      if (requireRunning)
        return dependency.id
      ctx.log(entry, 'system', `starting dependency "${dependency.id}" first`)
      // Not awaited outright: a stop of this entry must not wait out the dependency's own bootstrap.
      const started: { settled: boolean, result: StartResult | null } = { settled: false, result: null }
      void ctx.start(dependency.id)
        .then((result) => {
          started.result = result
        })
        .catch((error: unknown) => logger.error(`could not start the dependency ${dependency.id}`, error))
        .finally(() => {
          started.settled = true
        })
      while (!started.settled && current()) await delay(100)
      if (!current())
        return null
      // A dependency that refused is the answer: this entry cannot be served without it.
      if (started.result !== null && !started.result.ok)
        return dependency.id
    }

    const deadline = Date.now() + dependency.health.startTimeoutMs
    const isReady = (): boolean => {
      const status = statusOf(target)
      if (status !== 'running')
        return false
      // "Healthy" specifically: in http mode `unknown` means nobody has checked it yet. `disabled`
      // means no health check, so `running` is all there is.
      return target.health === 'healthy' || target.health === 'disabled'
    }

    while (!isReady() && Date.now() < deadline && current()) await delay(250)
    if (!current())
      return null

    if (!isReady()) {
      const status = statusOf(target)
      // An entry that exited is not going to recover on its own: that is the refusal above.
      if (status === 'crashed' || status === 'conflict' || status === 'stopped')
        return dependency.id
      ctx.log(entry, 'system', `dependency "${dependency.id}" is ${status}/${target.health} — starting anyway`)
    }
  }
  return null
}
