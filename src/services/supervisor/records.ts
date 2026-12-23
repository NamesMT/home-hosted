import type { ActionReason } from '#src/helpers/action-result'
import type { ProcessBirth, ProcessLiveness } from '#src/providers/port'
import type { Entry, SupervisorContext } from '#src/services/supervisor/entry'
import type { ServerOrphan } from '#src/shared/contracts'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { clearEntryState, entryStatePath, readEntryState, writeEntryState } from '#src/providers/entry-state'
import { isProcessAlive, processLiveness, terminatePids } from '#src/providers/port'
import { processCarriesServerId } from '#src/providers/proc'
import { isPersistentRun } from '#src/services/supervisor/entry'

/** What this entry's own state file says about the child the last panel spawned. */
export type RecordedChild
  = | { kind: 'none' }
    | { kind: 'adopt', pid: number, startedAt: number | null }
    /** Recorded, so it was running when that panel died, and gone now: the caller reports a crash. */
    | { kind: 'gone', pid: number, startedAt: number | null, recycled: boolean }
    | { kind: 'blocked', error: string, reason: ActionReason }

type GoneChild = Extract<RecordedChild, { kind: 'gone' }>

/** The decisions that have to survive this panel, and nothing else. */
export function persistEntryState(nannyDir: string, entry: Entry): void {
  // A removed entry's file was reclaimed; the async stop that follows must not recreate it.
  if (entry.removed)
    return
  writeEntryState(entryStatePath(nannyDir, entry.config.id), {
    restarts: entry.restarts,
    healthRestarts: entry.healthRestarts,
    bootstrapDone: entry.bootstrapDone,
    // Carried, not recomputed: a rewrite without it silently drops a restore's staged load.
    pendingLoad: entry.pendingLoad,
    // A persistent entry's nanny state is already its record; a second one could only disagree.
    lastPid: isPersistentRun(entry) ? null : entry.lastChild?.pid ?? null,
    lastStartedAt: isPersistentRun(entry) ? null : entry.lastChild?.startedAt ?? null,
  })
}

/**
 * The child this entry's state file recorded, when it is still that same process. Birth time and the
 * marker decide, never liveness alone; a pid this platform cannot place is never adopted on a guess.
 */
export async function resolveRecordedChild(ctx: SupervisorContext, entry: Entry): Promise<RecordedChild> {
  const recorded = entry.lastChild
  if (recorded === null)
    return { kind: 'none' }

  // Never adopt the panel itself.
  if (recorded.pid === process.pid) {
    entry.lastChild = null
    ctx.persist(entry)
    return { kind: 'none' }
  }

  // An older file has no birth stamp, and 0 would read as recycled, so liveness is all it can be judged by.
  const liveness = await pidLiveness(recorded.pid, recorded.startedAt)
  if (liveness === 'gone' || liveness === 'recycled') {
    return clearGoneRecord(ctx, entry, recorded, liveness === 'recycled')
  }

  if (await processCarriesServerId(recorded.pid, entry.config.id))
    return { kind: 'adopt', pid: recorded.pid, startedAt: recorded.startedAt > 0 ? recorded.startedAt : null }

  // Alive and unattributable (Windows has no per-process env). With a port the preflight still has
  // witnesses; without one, refusing beats a duplicate portless worker.
  if (entry.config.port !== null)
    return { kind: 'none' }

  const error = `pid ${recorded.pid} may be a child this panel started for "${entry.config.id}" before it died, and this platform cannot confirm whose it is — not starting a second copy, stop pid ${recorded.pid} to clear it`
  entry.status = 'conflict'
  entry.lastError = error
  ctx.log(entry, 'system', error)
  ctx.publishServer(entry)
  // A likely survivor of this very entry: starting beside it would be the duplicate it guards against.
  return { kind: 'blocked', error, reason: 'busy' }
}

/** Clears the durable record of the last child, once that pid is known to be gone. */
export function forgetRecordedChild(ctx: SupervisorContext, entry: Entry, pid: number | null): void {
  if (pid === null || entry.lastChild === null || entry.lastChild.pid !== pid)
    return
  entry.lastChild = null
  ctx.persist(entry)
}

/**
 * Reports a recorded child that is gone as the end of a run: always an exit, and at boot also a crash.
 * No `runtimeMs` (the panel's downtime is not the server's uptime). `crashed` is load-bearing:
 * `needsAttention` and `/healthz` read it.
 */
export function reportRecordedChildGone(
  ctx: SupervisorContext,
  entry: Entry,
  gone: GoneChild,
  options: { reportAway: boolean },
): void {
  const why = gone.recycled
    ? `pid ${gone.pid} belongs to another process now`
    : `pid ${gone.pid} is not running`
  const exit = `the child this panel started is gone (${why})`
  ctx.options.history.record(entry.config.id, { type: 'exit', detail: exit })
  ctx.log(entry, 'system', exit)
  if (!options.reportAway)
    return

  const detail = `it was running when the panel died and is gone now (${why})`
  // Only for an entry nothing is about to take over: a boot that will start it reports the crash and
  // then publishes the fresh run's status, so a `crashed` set here would be a frame nobody sees.
  if (entry.status !== 'starting' && entry.status !== 'running')
    entry.status = 'crashed'
  entry.lastError = detail
  ctx.options.history.record(entry.config.id, { type: 'crash', detail })
  ctx.notify(entry, 'crash', detail)
  ctx.publishServer(entry)
}

/**
 * The boot sweep's narrower `resolveRecordedChild`: a gone record, cleared as it is read so it is not
 * reported twice. Never touches a pid that cannot be proven gone.
 */
export async function takeGoneRecordedChild(ctx: SupervisorContext, entry: Entry): Promise<GoneChild | null> {
  const recorded = entry.lastChild
  if (recorded === null || entry.config.persistent || !entry.config.enabled || entry.removed)
    return null
  if (recorded.pid === process.pid) {
    entry.lastChild = null
    ctx.persist(entry)
    return null
  }

  const liveness = await pidLiveness(recorded.pid, recorded.startedAt)
  if (liveness !== 'gone' && liveness !== 'recycled')
    return null

  return clearGoneRecord(ctx, entry, recorded, liveness === 'recycled')
}

function clearGoneRecord(ctx: SupervisorContext, entry: Entry, recorded: { pid: number, startedAt: number }, recycled: boolean): GoneChild {
  entry.lastChild = null
  ctx.persist(entry)
  return { kind: 'gone', pid: recorded.pid, startedAt: recorded.startedAt > 0 ? recorded.startedAt : null, recycled }
}

/**
 * A recorded pid's liveness: a birth stamp decides `'recycled'`, an old record without one gets
 * `'unknown'` (alive) or `'gone'`. A record is gone on `'gone'`/`'recycled'`; a survivor runs on
 * `'live'`/`'unknown'`. Not for a 1 Hz poll: a birth read spawns a process on macOS and Windows.
 */
export function pidLiveness(pid: number, startedAt: number): Promise<ProcessLiveness> {
  return startedAt > 0
    ? processLiveness(pid, startedAt)
    : Promise.resolve(isProcessAlive(pid) ? 'unknown' : 'gone')
}

/** How long an orphan's birth check is trusted before it is read again. */
const ORPHAN_BIRTH_RECHECK_MS = 15_000

/** Birth verdicts of earlier scans, keyed by `(pid, startedAt)`: a birth read costs a process spawn on some platforms. */
export type OrphanLivenessCache = Map<string, { liveness: ProcessLiveness, at: number }>

/**
 * Processes this panel started that no configured entry claims any more, read from the state
 * directory. Birth checks are cached for `ORPHAN_BIRTH_RECHECK_MS`; death is seen on the next scan.
 */
export async function scanOrphans(
  nannyDir: string,
  owned: (id: string) => boolean,
  options: { cache?: OrphanLivenessCache, now?: number, readBirth?: (pid: number) => Promise<ProcessBirth | null> } = {},
): Promise<ServerOrphan[]> {
  let names: string[]
  try {
    names = fs.readdirSync(nannyDir)
  }
  catch {
    return []
  }

  const now = options.now ?? Date.now()
  const seen = new Set<string>()
  const found: ServerOrphan[] = []
  for (const name of names) {
    if (!name.endsWith('.run.json'))
      continue
    const id = name.slice(0, -'.run.json'.length)
    if (owned(id))
      continue
    const state = readEntryState(path.join(nannyDir, name))
    const pid = state?.lastPid ?? null
    if (pid === null || pid === process.pid)
      continue
    const startedAt = state?.lastStartedAt ?? 0
    // A pid born after the record is a stranger, and reporting it would offer a one-click SIGTERM of
    // it. No stamp can only be judged by liveness, and `unknown` counts as alive.
    let liveness: ProcessLiveness
    if (!isProcessAlive(pid)) {
      liveness = 'gone'
    }
    else if (startedAt <= 0) {
      liveness = 'unknown'
    }
    else {
      const key = `${pid}:${startedAt}`
      seen.add(key)
      const cached = options.cache?.get(key)
      if (cached !== undefined && now - cached.at < ORPHAN_BIRTH_RECHECK_MS) {
        liveness = cached.liveness
      }
      else {
        liveness = await processLiveness(pid, startedAt, { readBirth: options.readBirth })
        options.cache?.set(key, { liveness, at: now })
      }
    }
    if (liveness === 'gone' || liveness === 'recycled')
      continue
    found.push({ serverId: id, pid, startedAt: startedAt > 0 ? startedAt : null })
  }
  // Only what this scan still saw, so the cache cannot grow past the state directory.
  for (const key of options.cache?.keys() ?? []) {
    if (!seen.has(key))
      options.cache?.delete(key)
  }
  return found
}

/** Why an orphan stop refused: nothing (any more) to stop, or a process that outlived SIGKILL. */
export type OrphanStopRefusal = 'gone' | 'survivor'

/**
 * Stops one orphan; its record is cleared only once the pid is gone, so a survivor stays findable.
 * Liveness is read fresh, never from the scan's cache: a pid that exited and was reused is a stranger.
 */
export async function stopOrphanProcess(
  nannyDir: string,
  orphan: ServerOrphan,
  options: { readBirth?: (pid: number) => Promise<ProcessBirth | null> } = {},
): Promise<{ ok: true, forced: number[] } | { ok: false, error: string, reason: OrphanStopRefusal }> {
  const liveness = orphan.startedAt === null
    ? (isProcessAlive(orphan.pid) ? 'unknown' : 'gone')
    : await processLiveness(orphan.pid, orphan.startedAt, { readBirth: options.readBirth })
  if (liveness === 'gone' || liveness === 'recycled') {
    // The orphan is gone either way; what holds the pid now is not ours to signal.
    clearEntryState(entryStatePath(nannyDir, orphan.serverId))
    return liveness === 'gone'
      ? { ok: false, error: `pid ${orphan.pid} is not running any more`, reason: 'gone' }
      : { ok: false, error: `pid ${orphan.pid} belongs to another process now — not signalled`, reason: 'gone' }
  }
  const { forced } = await terminatePids([orphan.pid], { graceMs: 5000 })
  if (isProcessAlive(orphan.pid))
    return { ok: false, error: `pid ${orphan.pid} survived the stop — kill it from a shell, its record is kept`, reason: 'survivor' }
  clearEntryState(entryStatePath(nannyDir, orphan.serverId))
  return { ok: true, forced }
}
