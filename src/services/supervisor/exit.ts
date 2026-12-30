import type { ChildProcess } from 'node:child_process'
import type { Entry, StartResult, SupervisorContext } from '#src/services/supervisor/entry'
import type { PersistentEntries } from '#src/services/supervisor/persistent'
import { computeBackoff } from '#src/helpers/backoff'
import { logger } from '#src/helpers/logger'
import { describeNannyExit } from '#src/providers/nanny'
import { isPersistentRun } from '#src/services/supervisor/entry'
import { endProcessReadings, resetHealth } from '#src/services/supervisor/health'
import { forgetRecordedChild } from '#src/services/supervisor/records'

/** What follows when an entry's process ends: the record of it, and the retry or the crash. */

export interface ExitContext extends SupervisorContext {
  /** Drops what the process sampler holds about a pid that is gone. */
  forgetSample: (pid: number) => void
  start: (id: string, options: { retry: true }) => Promise<StartResult>
}

export function handleExit(ctx: ExitContext, persistent: PersistentEntries, entry: Entry, child: ChildProcess, code: number | null, signal: NodeJS.Signals | null): void {
  if (entry.child !== child)
    return
  if (entry.pid !== null)
    ctx.forgetSample(entry.pid)
  // A nanny's own exit code is only a mirror: the state file decides the reason.
  const managedByNanny = isPersistentRun(entry)
  if (managedByNanny)
    persistent.consumeExit(entry)
  const nannyExit = entry.nannyExit
  entry.nannyExit = null
  // Read and cleared with the run: an exit nobody asked for must not inherit the last stop's origin.
  const stopOrigin = entry.stopOrigin
  entry.stopOrigin = null

  entry.child = null
  endProcessReadings(entry)
  // Health describes a process; kept, a crashed server whose port a stranger holds read as green.
  resetHealth(entry)
  entry.exitCode = managedByNanny ? nannyExit?.code ?? null : code
  entry.exitSignal = managedByNanny ? nannyExit?.signal ?? null : signal

  // Known exited: pids are recycled, and a record kept past its process is a false adoption waiting.
  forgetRecordedChild(ctx, entry, child.pid ?? null)

  // Both null means the process never got off the ground, so its error says more than "code null".
  const neverStarted = nannyExit !== null
    ? nannyExit.code === null && nannyExit.signal === null
    : code === null && signal === null && entry.lastError !== null
  const detail = neverStarted
    ? (entry.lastError ?? 'the entry could not start')
    // One formatter for both kinds of exit, so the same event reads the same however it was run.
    : nannyExit !== null
      ? describeNannyExit(nannyExit)
      : describeNannyExit({ code, signal, runtimeMs: 0, at: Date.now() })
  const ranForMs = nannyExit?.runtimeMs ?? (entry.startedAt === null ? 0 : Date.now() - entry.startedAt)

  // Every exit feeds the rolling window, except a removed entry's: its history was reclaimed.
  if (!entry.removed) {
    ctx.options.history.record(entry.config.id, {
      type: 'exit',
      detail,
      runtimeMs: ranForMs,
      ...stopOrigin,
    })
  }

  afterExit(ctx, entry, detail, ranForMs, neverStarted)
}

/** An adopted successor disappeared: fall back to the normal lifecycle. */
export function handleAdoptedExit(ctx: ExitContext, persistent: PersistentEntries, entry: Entry): void {
  const adoptedPid = entry.pid
  if (entry.pid !== null)
    ctx.forgetSample(entry.pid)
  // A nanny that vanished while we watched still leaves the real exit behind.
  if (isPersistentRun(entry))
    persistent.consumeExit(entry)
  entry.exitCode = entry.nannyExit?.code ?? null
  entry.exitSignal = entry.nannyExit?.signal ?? null
  const ranForMs = entry.nannyExit?.runtimeMs ?? (entry.startedAt === null ? 0 : Date.now() - entry.startedAt)
  const detail = entry.nannyExit === null ? 'adopted process exited' : describeNannyExit(entry.nannyExit)
  entry.nannyExit = null
  // Known gone: a pid record kept past its process is a later boot adopting a stranger.
  forgetRecordedChild(ctx, entry, adoptedPid)
  endProcessReadings(entry)
  resetHealth(entry)
  if (!entry.removed) {
    ctx.options.history.record(entry.config.id, {
      type: 'exit',
      detail,
      runtimeMs: ranForMs,
    })
  }
  ctx.log(entry, 'system', `the adopted process is gone after ${Math.max(1, Math.round(ranForMs / 1000))}s`)
  afterExit(ctx, entry, detail, ranForMs, false)
}

/** Once a process is gone, spawned or adopted: back off and retry, or record the crash. */
function afterExit(ctx: ExitContext, entry: Entry, detail: string, ranForMs: number, neverStarted: boolean): void {
  const ranFor = `${Math.max(1, Math.round(ranForMs / 1000))}s`

  if (entry.stopping) {
    entry.status = 'stopped'
    ctx.publishServer(entry)
    return
  }

  const restart = entry.config.restart
  if (ranForMs >= restart.resetAfterMs)
    entry.restarts = 0
  // On disk before the retry decision, in case the panel dies again.
  ctx.persist(entry)

  ctx.log(entry, 'system', neverStarted ? `did not start: ${detail}` : `exited with ${detail} after ${ranFor}`)
  entry.lastError = neverStarted ? detail : `exited with ${detail}`

  if (restart.enabled && entry.restarts < restart.maxRetries) {
    entry.restarts += 1
    ctx.persist(entry)
    const backoffMs = computeBackoff(entry.restarts, restart)
    entry.status = 'backoff'
    entry.nextRetryAt = Date.now() + backoffMs
    ctx.log(entry, 'system', `restart ${entry.restarts}/${restart.maxRetries} in ${backoffMs}ms`)
    const retry = (): void => {
      if (ctx.options.notifications.recoveryPaused(entry.config.id)) {
        entry.nextRetryAt = ctx.options.notifications.snoozedUntil(entry.config.id) ?? Date.now()
        entry.retryTimer = setTimeout(retry, 1000)
        entry.retryTimer.unref()
        return
      }
      entry.retryTimer = null
      void ctx.start(entry.config.id, { retry: true }).catch((error: unknown) => {
        logger.error(`could not restart ${entry.config.id}`, error)
      })
    }
    entry.retryTimer = setTimeout(retry, backoffMs)
    entry.retryTimer.unref()
  }
  else {
    entry.status = 'crashed'
    entry.nextRetryAt = null
    // The crash is the answer now; a flag left standing would announce a recovery that never came.
    entry.pendingRestart = null
    entry.lastError = restart.enabled
      ? `gave up after ${restart.maxRetries} retries (${detail})`
      : `${detail} (automatic restart disabled)`
    ctx.log(entry, 'system', entry.lastError)
    ctx.options.history.record(entry.config.id, {
      type: 'crash',
      detail: entry.lastError,
      runtimeMs: ranForMs,
    })
    ctx.notify(entry, 'crash', entry.lastError)
  }

  ctx.publishServer(entry)
}

export function clearRetry(entry: Entry): void {
  if (entry.retryTimer !== null) {
    clearTimeout(entry.retryTimer)
    entry.retryTimer = null
  }
}
