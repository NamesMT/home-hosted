import type { DeployOutcome } from '#src/services/deploy'
import type { Entry, StartResult, SupervisorContext } from '#src/services/supervisor/entry'
import type { ActionOrigin, DeployFailure, DeployResponse, ServerConfig } from '#src/shared/contracts'
import { setTimeout as delay } from 'node:timers/promises'
import { originOf, statusOf } from '#src/services/supervisor/entry'
import { resolveSpawn } from '#src/services/supervisor/spawn'
import { deployVerdict } from '#src/shared/deploy-verdict'

export interface DeployContext extends SupervisorContext {
  isDisposed: () => boolean
  restart: (id: string, origin: ActionOrigin) => Promise<StartResult>
}

/** `ok` is the steps' outcome, or with `undo` steps the new process's too; `restart` says what became of the restart; `failure` is for the caller alone. */
export interface DeployResult { ok: boolean, failure?: DeployFailure, restart?: DeployResponse['restart'], error?: string, code?: 'UNKNOWN_SERVER' | 'NO_DEPLOY' | 'DEPLOY_RUNNING' | 'DEPLOY_UNHEALTHY' }

const WATCH_MS = 250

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
  const oldRun = entry.startedAt
  // A stop cancels the sequence; the old process ending on its own does not, nor a restart by the panel.
  const stops = entry.stopCount
  const cancelled = (): boolean => ctx.isDisposed() || entry.stopCount !== stops
  const startedAt = Date.now()

  const { previousCommit, runDeploy } = await import('#src/services/deploy').catch((error: unknown) => {
    // An upgrade under a running panel can take the file away.
    entry.deploying = false
    throw error
  })
  const steps = async (config: ServerConfig, kind: 'deploy' | 'undo', commit: string | null): Promise<DeployOutcome> => {
    try {
      return await runDeploy(config, {
        cancelled,
        onChild: (child) => {
          entry.deployChild = child
        },
      }, {
        kind,
        ...(commit === null ? {} : { vars: { previousCommit: commit } }),
        log: (stream, text) => ctx.log(entry, stream, text),
        // The env its spawn resolves, minus the secrets no step was given.
        env: withhold => resolveSpawn(ctx, entry, withhold).env,
        current: () => entry.config,
        // All of them: a step without a secret can still print one it read from a file.
        secrets: () => Object.values(ctx.options.serverEnv?.(id) ?? {}),
      })
    }
    finally {
      entry.deployChild = null
    }
  }
  const record = (error: string | null, detail: string): void => {
    entry.deployLastAt = Date.now()
    entry.deployLastOutcome = error === null ? 'ok' : 'failed'
    entry.deployLastError = error
    ctx.options.history.record(id, { type: 'deploy', outcome: error === null ? 'ok' : 'failed', detail, runtimeMs: Date.now() - startedAt, ...origin })
  }
  const restart = async (): Promise<{ error: string } | { startedAt: number | null }> => {
    ctx.publishServer(entry)
    const restarted = await ctx.restart(id, origin)
    return restarted.ok ? { startedAt: entry.startedAt } : { error: restarted.error ?? 'unknown' }
  }
  /** Why the process that began at `began` is not up, or `null` once it is. */
  const watch = async (began: number | null): Promise<string | null> => {
    const since = Date.now()
    for (;;) {
      if (cancelled())
        return 'it was stopped during the wait'
      const verdict = deployVerdict(entry, began ?? 0, Date.now() - since)
      if (verdict !== null)
        return verdict.error ?? null
      await delay(WATCH_MS)
    }
  }

  try {
    const undo = deploy.undo ?? []
    const commit = await previousCommit(entry.config)
    if (commit !== null && 'error' in commit) {
      const error = `nothing was deployed: ${commit.error}`
      ctx.log(entry, 'system', error)
      record(error, error)
      ctx.notify(entry, 'deploy', error)
      ctx.publishServer(entry)
      return { ok: false, error }
    }
    const known = commit?.commit ?? null

    ctx.log(entry, 'system', `deploy: ${deploy.steps.length} step${deploy.steps.length === 1 ? '' : 's'}`)
    ctx.publishServer(entry)
    const outcome = await steps(entry.config, 'deploy', known)

    /** Runs the `undo` steps, then restarts what they brought back unless the old process still runs or `again` is off. Answers how it went, for the message. */
    const goBack = async (again: boolean, replaced: boolean): Promise<{ text: string, failure?: DeployFailure }> => {
      ctx.log(entry, 'system', `undo: ${undo.length} step${undo.length === 1 ? '' : 's'}`)
      // The entry's config of now, so what is withheld and where it runs follow an edit made meanwhile.
      const undone = await steps({ ...entry.config, deploy: { ...deploy, steps: undo } }, 'undo', known)
      if (!undone.ok)
        return { text: cancelled() ? 'the undo was stopped' : `the undo failed too: ${undone.error ?? 'unknown'}`, ...(undone.failure === undefined ? {} : { failure: undone.failure }) }
      if (!again || (!replaced && ['running', 'starting'].includes(entry.status) && entry.startedAt === oldRun))
        return { text: 'the undo steps ran' }
      const restarted = await restart()
      const problem = 'error' in restarted ? `the restart was refused: ${restarted.error}` : await watch(restarted.startedAt)
      return { text: problem === null ? 'the undo steps ran, and the server is up again' : `the undo steps ran, but the server is still not up: ${problem}` }
    }

    if (!outcome.ok) {
      const error = outcome.error ?? 'the deploy failed'
      record(error, `deploy failed: ${outcome.error ?? 'unknown'} (step ${outcome.failedStep ?? '?'})`)
      // A stop the person asked for is not a failed deploy and gets no failure notification.
      if (cancelled()) {
        ctx.log(entry, 'system', 'deploy stopped — the old process is still what runs')
        ctx.publishServer(entry)
        return { ok: false, error: 'the deploy was stopped' }
      }
      ctx.log(entry, 'system', statusOf(entry) === 'running' ? 'deploy failed — the old process is still running' : 'deploy failed')
      // The old process usually still runs, and then what it was built from comes back without a restart.
      const back = undo.length === 0 ? null : await goBack(wasUp && deploy.restart !== false, false)
      const message = back === null ? error : `${error}; ${back.text}`
      if (back !== null) {
        entry.deployLastError = message
        ctx.log(entry, 'system', back.text)
      }
      ctx.notify(entry, 'deploy', message)
      ctx.publishServer(entry)
      return { ok: false, error: message, ...(outcome.failure === undefined ? {} : { failure: outcome.failure }) }
    }

    const done = (): void => record(null, `deployed ${deploy.steps.length} step${deploy.steps.length === 1 ? '' : 's'}`)
    ctx.log(entry, 'system', 'deploy finished')
    // The restart is a separate action whose failure must not re-label the deploy. `deploying` stays set
    // across it so a second deploy cannot start over a service still starting.
    if (deploy.restart === false || !(wasUp || entry.status === 'running' || entry.status === 'starting')) {
      done()
      ctx.publishServer(entry)
      return { ok: true, restart: { outcome: 'skipped' } }
    }
    // With a way back, how the deploy ended is known only once the new process is up.
    if (undo.length === 0)
      done()
    const restarted = await restart()
    if ('error' in restarted)
      ctx.log(entry, 'system', `deployed, but the restart was refused: ${restarted.error}`)
    const answer: DeployResult = {
      ok: true,
      restart: 'error' in restarted
        ? { outcome: 'refused', error: restarted.error }
        : { outcome: 'started', ...(restarted.startedAt === null ? {} : { startedAt: restarted.startedAt }) },
    }
    // Without a way back the caller decides what to do, and need not wait for the verdict here.
    if (undo.length === 0)
      return answer
    const problem = 'error' in restarted ? `the restart was refused: ${restarted.error}` : await watch(restarted.startedAt)
    // A person who stopped it meanwhile decided already.
    if (problem === null || cancelled()) {
      done()
      ctx.publishServer(entry)
      return answer
    }

    const why = `the new version is not up: ${problem}`
    ctx.log(entry, 'system', why)
    const back = await goBack(true, true)
    const message = `${why}; ${back.text}`
    record(message, message)
    ctx.log(entry, 'system', back.text)
    ctx.notify(entry, 'deploy', message)
    ctx.publishServer(entry)
    return { ok: false, code: 'DEPLOY_UNHEALTHY', error: message, ...(back.failure === undefined ? {} : { failure: back.failure }) }
  }
  finally {
    entry.deploying = false
    entry.deployChild = null
  }
}
