import type { Entry, StartResult, SupervisorContext } from '#src/services/supervisor/entry'
import type { PersistentEntries } from '#src/services/supervisor/persistent'
import type { SupervisedPids } from '#src/services/supervisor/port-preflight'
import type { ActionOrigin, ServerConfig } from '#src/shared/contracts'
import { nannyChildPid, nannyIsAlive, nannyStatePath, nannyStopOptions } from '#src/providers/nanny'
import { killPortHolders } from '#src/providers/port'
import { terminate, terminatePid } from '#src/providers/process'
import { dependentsOf } from '#src/services/dependencies'
import { refuseLingeringStack, stopComposeStack } from '#src/services/supervisor/compose'
import { isActive, isPersistentRun, originOf } from '#src/services/supervisor/entry'
import { clearRetry } from '#src/services/supervisor/exit'
import { endHealthStreak, endProcessReadings, resetHealth } from '#src/services/supervisor/health'
import { pidLiveness } from '#src/services/supervisor/records'
import { killBootstrap, killDeployStep } from '#src/services/supervisor/spawn'
import { errorMessage } from '#src/shared/error-message'

export interface StopContext extends SupervisorContext {
  entry: (id: string) => Entry | undefined
  servers: () => ServerConfig[]
  supervisedPids: () => Promise<SupervisedPids>
}

/**
 * One stop, from cancelling whatever start is in flight to saying what is left running. It runs
 * synchronously up to its first await and sets `stopping` before then: the caller relies on it.
 * `forRestart` is the panel's own restart, which a deploy in flight goes on through.
 */
export async function runStop(ctx: StopContext, persistent: PersistentEntries, entry: Entry, options: Partial<ActionOrigin> = {}, forRestart = false): Promise<StartResult> {
  // Who asked, on the entry for the exit this teardown causes to record. Only a stop *someone asked
  // for* has one: a self-exit, a policy restart and a removed entry's teardown all leave it null.
  entry.stopOrigin = options.actor === undefined ? null : originOf(options, options.actor)
  clearRetry(entry)
  entry.nextRetryAt = null

  // Set first: it refuses a new start while this one runs.
  entry.stopping = true
  // A start in flight is cancelled and waited out, so nothing it was about to do lands after this.
  entry.runToken += 1
  killBootstrap(entry)
  if (!forRestart) {
    entry.stopCount += 1
    // A deploy step in flight is ended with its process group, or the stop waits out its whole timeout.
    if (entry.deployChild !== null) {
      ctx.log(entry, 'system', 'stopping the deploy step in flight')
      killDeployStep(entry)
    }
  }

  await entry.startTask?.catch(() => undefined)

  // A persistent entry this panel never attached to (`--no-autostart`, a hand edit) has no handle;
  // adopt it first, or "stopped" would be answered while the nanny kept running.
  if (entry.config.persistent && entry.child === null && entry.pid === null) {
    const result = await persistent.resume(entry).catch((error: unknown) => {
      entry.lastError = `Could not check the persistent server: ${errorMessage(error)}`
      return 'blocked'
    })
    if (result === 'blocked') {
      entry.stopping = false
      entry.stopOrigin = null
      return { ok: false, error: entry.lastError! }
    }
  }

  if (entry.child === null && entry.pid === null) {
    // Nothing of ours runs, but a compose entry's server is its containers, which may still be up.
    const stack = await stopComposeStack(ctx, entry)
    // Cleared after the await, like the tail below.
    entry.stopping = false
    if (refuseLingeringStack(ctx, entry, stack))
      return { ok: false, error: entry.lastError!, reason: 'lingering-stack' }
    entry.status = 'stopped'
    ctx.publishServer(entry)
    return { ok: true }
  }

  // A single stop does not cascade, but it must say who is now running without its dependency.
  const orphaned = dependentsOf(entry.config, ctx.servers())
    .filter((dependent) => {
      const state = ctx.entry(dependent.id)
      return state !== undefined && isActive(state)
    })
  if (orphaned.length > 0)
    ctx.log(entry, 'system', `still running and depending on this: ${orphaned.map(dependent => dependent.id).join(', ')}`)

  // An adopted nanny is not our ChildProcess. Re-check the current launch before signalling.
  const nannyState = isPersistentRun(entry) ? persistent.readState(entry.config.id) : null
  if (entry.adopted && entry.nannyPid !== null && (nannyState === null || nannyState.nannyPid !== entry.nannyPid
    || nannyState.startedAt !== entry.startedAt || !await nannyIsAlive(nannyState, entry.config.id, { statePath: nannyStatePath(ctx.options.nannyDir, entry.config.id) }))) {
    entry.stopping = false
    entry.stopOrigin = null
    entry.lastError = 'Could not verify the adopted nanny. No signal was sent.'
    ctx.publishServer(entry)
    return { ok: false, error: entry.lastError }
  }
  entry.status = 'stopping'
  ctx.publishServer(entry)

  // A persistent entry's server is the nanny's child; a stop the nanny cannot forward (`SIGKILL`,
  // `killGroup: false`) would leave it running, so its pid is read from the state file.
  // An adopted successor is not our child: same shutdown, signalled by pid.
  const stopOptions = isPersistentRun(entry) ? nannyStopOptions(entry.config.stop) : entry.config.stop
  let outcome: 'exited' | 'force-killed' = 'exited'
  if (entry.child === null && entry.pid !== null) {
    // Read fresh: the tick's identity check can be seconds old, and a recycled pid (or its group) is a stranger.
    const pid = entry.pid
    if (await pidLiveness(pid, entry.startedAt ?? 0) === 'recycled')
      ctx.log(entry, 'system', `pid ${pid} belongs to another process now — not signalled`)
    else
      outcome = await terminatePid(pid, stopOptions)
  }
  else {
    outcome = await terminate(entry.child!, stopOptions)
  }
  if (outcome === 'force-killed')
    ctx.log(entry, 'system', 'force-killed after grace period')

  // The nanny is gone by now, so its recorded child is signalled only while it is provably that child.
  const nannyChild = nannyState !== null && !entry.config.stop.killGroup ? await nannyChildPid(nannyState) : null
  if (nannyChild !== null)
    await terminatePid(nannyChild, { ...entry.config.stop, killGroup: false })

  const { port, stop } = entry.config
  if (stop.killPortHolders && port !== null) {
    // Only a stranger: a port held by a server this panel supervises is never killed from here.
    const leftover = await killPortHolders(port, (await ctx.supervisedPids()).pids)
    if (leftover.length > 0)
      ctx.log(entry, 'system', `port ${port} was still held by pid ${leftover.join(', ')} — killed`)
  }

  // A pid that outlived SIGKILL keeps its records and is not reported "stopped". Birth time and pid
  // together (pids are recycled); `'unknown'` still counts as a survivor.
  const survivorLiveness = entry.pid === null
    ? 'gone'
    : await pidLiveness(entry.pid, entry.startedAt ?? 0)
  const survivor = survivorLiveness === 'live' || survivorLiveness === 'unknown'
    ? entry.pid
    : null
  // Read before the await-free tail below: a gone or recycled recorded child must not be chased by a later boot.
  const recordedChild = entry.lastChild
  const recordedLiveness = recordedChild === null
    ? null
    : await pidLiveness(recordedChild.pid, recordedChild.startedAt)
  const recordedGone = recordedLiveness === 'gone' || recordedLiveness === 'recycled'
  const persistentRun = isPersistentRun(entry)
  if (persistentRun)
    persistent.finishStop(entry, survivor)

  entry.child = null
  // A SIGKILL, an adopted wrapper or a `compose up -d` from elsewhere leaves the containers up, so
  // the stack is ended too and confirmed by a fresh listing.
  const stack = await stopComposeStack(ctx, entry)
  // Cleared after the last await: earlier, a `start()` could spawn in the gap and this tail would clobber
  // the new run. There is no await between here and the writes below.
  entry.stopping = false
  endProcessReadings(entry)
  // A survivor keeps its pid and how it was run: a second stop signals it again (as a nanny's, if
  // it was one), and the entry stays active rather than looking free to start beside it.
  if (survivor !== null) {
    entry.pid = survivor
    entry.runPersistent = persistentRun
  }
  entry.nannyExit = null
  // The streak goes with the run; the verdict too, unless a survivor keeps its `conflict` outcome.
  endHealthStreak(entry)
  if (survivor === null || !entry.config.health.enabled)
    resetHealth(entry)
  if (recordedGone) {
    entry.lastChild = null
    ctx.persist(entry)
  }
  // A container that stayed up is a refusal for the same reason a pid is.
  const lingering = refuseLingeringStack(ctx, entry, stack)
  if (survivor !== null)
    entry.lastError = `pid ${survivor} survived the stop`
  entry.status = survivor === null && !lingering ? 'stopped' : 'conflict'
  ctx.log(entry, 'system', entry.status === 'stopped' ? 'stopped' : entry.lastError!)
  ctx.publishServer(entry)
  return entry.status === 'stopped'
    ? { ok: true, ...(orphaned.length === 0 ? {} : { dependents: orphaned.map(dependent => dependent.id) }) }
    : { ok: false, error: entry.lastError!, reason: survivor !== null ? 'survivor' : 'lingering-stack' }
}
