import type { NannyState, StopConfig } from '#src/shared/contracts'
import fs from 'node:fs'
import path from 'node:path'
import { type } from 'arktype'
import { inspectNanny, NANNY_TRAPPED_SIGNALS, nannyChildPid, nannyIsAlive, nannySpecPath, nannyStatePath, nannyStopOptions, readNannyState, SPEC_SUFFIX, usesNannyProof } from '#src/providers/nanny'
import { isProcessAlive } from '#src/providers/port'
import { terminatePid } from '#src/providers/process'
import { stopSchema, workspaceIdSchema } from '#src/shared/contracts'

/**
 * Finds and ends the persistent entries a host is running, with no panel in the loop (`down
 * --with-persistent`, often after the panel is gone). The nanny is signalled: it forwards the entry's
 * own `stop` policy to its child.
 */

/** One live persistent entry, as its state file describes it. */
export interface PersistentHandle {
  workspaceId: string
  serverId: string
  state: NannyState
  unverified?: boolean
  dir: string
}

/**
 * Every workspace's state directory, from `hhDir` rather than `workspaceStateDir()`, so `--home`
 * elsewhere never sweeps this process's state.
 */
export function stateDirs(hhDir: string): Array<{ workspaceId: string, dir: string }> {
  try {
    return fs.readdirSync(hhDir, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && !entry.name.startsWith('.'))
      .map(entry => entry.name)
      .filter(id => !(workspaceIdSchema(id) instanceof type.errors))
      .map(workspaceId => ({ workspaceId, dir: path.join(hhDir, workspaceId, '.state') }))
  }
  catch {
    return []
  }
}

/**
 * The persistent entries whose nanny is running right now. `<id>.run.json` is a non-persistent
 * child's record and is skipped; `nannyIsAlive` checks identity, not just the pid.
 */
export async function livePersistentEntries(hhDir: string): Promise<PersistentHandle[]> {
  const found: PersistentHandle[] = []

  for (const { workspaceId, dir } of stateDirs(hhDir)) {
    let names: string[]
    try {
      names = fs.readdirSync(dir)
    }
    catch {
      continue
    }

    for (const name of names) {
      if (!name.endsWith('.json') || name.endsWith(SPEC_SUFFIX))
        continue
      // A file that disagrees with its own name is not something to act on.
      const serverId = name.slice(0, -'.json'.length)
      const state = readNannyState(path.join(dir, name))
      if (state === null || state.serverId !== serverId)
        continue
      const status = await inspectNanny(state, serverId, { statePath: path.join(dir, name) })
      if (status === 'live')
        found.push({ workspaceId, serverId, state, dir })
      else if (status === 'orphan' || (status === 'unknown' && usesNannyProof(state)))
        found.push({ workspaceId, serverId, state, dir, unverified: true })
    }
  }
  return found
}

/** What one stop did, so a survivor is reported rather than dressed up as success. */
export interface PersistentStop {
  handle: PersistentHandle
  stopped: boolean
  error: string | null
}

/**
 * Stops these entries and consumes the record of each one that ended. `stopFor` gives each entry's
 * own grace period, or a slow shutdown would escalate to `SIGKILL`.
 */
export async function stopPersistentEntries(
  handles: PersistentHandle[],
  options: {
    stopFor?: (handle: PersistentHandle) => StopConfig
    /** Test seam: `SIGKILL` and an unsignallable pid cannot be staged. Only the terminator is replaced. */
    terminate?: typeof terminatePid
    /** Whether the state's child pid is still the process the nanny spawned (`nannyChildPid`). */
    childPid?: typeof nannyChildPid
  } = {},
): Promise<PersistentStop[]> {
  const results: PersistentStop[] = []
  const terminate = options.terminate ?? terminatePid
  // `.assert` returns the value with defaults filled in, typed without the errors union.
  const defaultStop = stopSchema.assert({})

  for (const handle of handles) {
    const stop = options.stopFor?.(handle) ?? defaultStop
    const { state, dir, serverId } = handle
    const statePath = nannyStatePath(dir, serverId)
    const current = readNannyState(statePath)
    if (handle.unverified || (usesNannyProof(state) && (!current?.proof || current.proof.key !== state.proof?.key
      || current.nannyPid !== state.nannyPid || current.childPid !== state.childPid || !await nannyIsAlive(current, serverId, { statePath })))) {
      results.push({ handle, stopped: false, error: 'Cannot verify the nanny. No signal was sent and its record was kept.' })
      continue
    }
    const nanny = await terminate(state.nannyPid, nannyStopOptions(stop))

    // A nanny that survived keeps its record: it is the only way a later boot can find it.
    if (isProcessAlive(state.nannyPid)) {
      results.push({ handle, stopped: false, error: `pid ${state.nannyPid} survived the stop — its record is kept, so the next \`up\` can still find it` })
      continue
    }

    // A signal the nanny does not trap (SIGKILL above all) ends it without forwarding, and with
    // `killGroup: false` the group signal never reached the child: stop the child by its recorded pid.
    // The configured signal decides this, not the terminator's result label.
    const orphaned = state.childPid !== null && state.childPid > 0
      && !stop.killGroup
      && (!NANNY_TRAPPED_SIGNALS.has(stop.signal) || nanny === 'force-killed')
    // Only once it is known to be that child: the pid may be recycled already.
    const child = orphaned ? await (options.childPid ?? nannyChildPid)(state) : null
    if (child !== null)
      await terminate(child, { signal: 'SIGKILL', killGroup: false, graceMs: 0 })

    const latest = readNannyState(nannyStatePath(dir, serverId))
    if (latest !== null && (latest.nannyPid !== state.nannyPid || latest.startedAt !== state.startedAt || latest.proof?.key !== state.proof?.key)) {
      results.push({ handle, stopped: false, error: 'The entry changed while stopping. Its new record was kept.' })
      continue
    }
    consumeRecord(dir, serverId)
    results.push({ handle, stopped: true, error: null })
  }
  return results
}

/** The record goes only once its process is gone, or the next boot would falsely reattach. */
function consumeRecord(dir: string, serverId: string): void {
  for (const file of [nannyStatePath(dir, serverId), nannySpecPath(dir, serverId)]) {
    try {
      fs.rmSync(file, { force: true })
    }
    catch {
      // A file this process may not remove is the next boot's business, not a stop failure.
    }
  }
}
