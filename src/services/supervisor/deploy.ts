import type { Entry, StartResult, SupervisorContext } from '#src/services/supervisor/entry'
import type { ActionOrigin, DeployFailure, DeployResponse } from '#src/shared/contracts'
import { originOf, statusOf } from '#src/services/supervisor/entry'
import { resolveSpawn } from '#src/services/supervisor/spawn'

export interface DeployContext extends SupervisorContext {
  isDisposed: () => boolean
  restart: (id: string, origin: ActionOrigin) => Promise<StartResult>
}

/** `ok` is the steps' outcome alone; `restart` says what became of the restart after them; `failure` is for the caller alone. */
export interface DeployResult { ok: boolean, failure?: DeployFailure, restart?: DeployResponse['restart'], error?: string, code?: 'UNKNOWN_SERVER' | 'NO_DEPLOY' | 'DEPLOY_RUNNING' }

/** Runs this entry's `deploy` steps, then restarts it unless `restart` is off. Rules: `docs/SERVERS.md` → Deploying. */
export async function deployEntry(ctx: DeployContext, entry: Entry, options: Partial<ActionOrigin>): Promise<DeployResult> {
  const id = entry.config.id
  const deploy = entry.config.deploy
  if (deploy === undefined || deploy === null)
    return { ok: false, error: `server "${id}" has no deploy steps`, code: 'NO_DEPLOY' }
  if (entry.deploying)
    return { ok: false, error: `server "${id}" is already deploying`, code: 'DEPLOY_RUNNING' }

  // Whoever asked for the deploy, not whoever started the process it replaces.
  const origin = originOf(options, 'user')
  entry.deploying = true
  entry.deployChild = null
  // Whether it was meant to be up: a build can crash the old process, and the new version must still start.
  const wasUp = ['running', 'starting', 'backoff'].includes(entry.status)
  // A stop cancels the sequence; the old process ending on its own does not.
  const stops = entry.stopCount
  const cancelled = (): boolean => ctx.isDisposed() || entry.stopping || entry.stopCount !== stops
  const startedAt = Date.now()

  try {
    ctx.log(entry, 'system', `deploy: ${deploy.steps.length} step${deploy.steps.length === 1 ? '' : 's'}`)
    ctx.publishServer(entry)
    const { runDeploy } = await import('#src/services/deploy')
    const outcome = await runDeploy(entry.config, {
      cancelled,
      onChild: (child) => {
        entry.deployChild = child
      },
    }, {
      log: (stream, text) => ctx.log(entry, stream, text),
      // The env its spawn resolves, minus the secrets no step was given.
      env: withhold => resolveSpawn(ctx, entry, withhold).env,
      current: () => entry.config,
      // All of them: a step without a secret can still print one it read from a file.
      secrets: () => Object.values(ctx.options.serverEnv?.(id) ?? {}),
    })

    entry.deployChild = null
    entry.deployLastAt = Date.now()
    entry.deployLastOutcome = outcome.ok ? 'ok' : 'failed'
    entry.deployLastError = outcome.ok ? null : (outcome.error ?? 'the deploy failed')
    ctx.options.history.record(entry.config.id, {
      type: 'deploy',
      outcome: outcome.ok ? 'ok' : 'failed',
      detail: outcome.ok
        ? `deployed ${deploy.steps.length} step${deploy.steps.length === 1 ? '' : 's'}`
        : `deploy failed: ${outcome.error ?? 'unknown'} (step ${outcome.failedStep ?? '?'})`,
      runtimeMs: Date.now() - startedAt,
      ...origin,
    })

    if (!outcome.ok) {
      // A stop the person asked for is not a failed deploy and gets no failure notification.
      if (cancelled()) {
        ctx.log(entry, 'system', 'deploy stopped — the old process is still what runs')
        ctx.publishServer(entry)
        return { ok: false, error: 'the deploy was stopped' }
      }
      ctx.notify(entry, 'deploy', entry.deployLastError ?? 'the deploy failed')
      ctx.log(entry, 'system', statusOf(entry) === 'running' ? 'deploy failed — the old process is still running' : 'deploy failed')
      ctx.publishServer(entry)
      return { ok: false, error: entry.deployLastError ?? 'the deploy failed', ...(outcome.failure === undefined ? {} : { failure: outcome.failure }) }
    }

    ctx.log(entry, 'system', 'deploy finished')
    // The restart is a separate action whose failure must not re-label the deploy. `deploying` stays set
    // across it so a second deploy cannot start over a service still starting.
    if (deploy.restart !== false && (wasUp || entry.status === 'running' || entry.status === 'starting')) {
      ctx.publishServer(entry)
      const restarted = await ctx.restart(id, origin)
      // Either way the deploy succeeded; saying otherwise would contradict the history event above.
      if (!restarted.ok) {
        const error = restarted.error ?? 'unknown'
        ctx.log(entry, 'system', `deployed, but the restart was refused: ${error}`)
        return { ok: true, restart: { outcome: 'refused', error } }
      }
      return { ok: true, restart: { outcome: 'started', ...(entry.startedAt === null ? {} : { startedAt: entry.startedAt }) } }
    }
    ctx.publishServer(entry)
    return { ok: true, restart: { outcome: 'skipped' } }
  }
  finally {
    entry.deploying = false
    entry.deployChild = null
  }
}
