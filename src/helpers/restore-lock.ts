import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { writeFileAtomic } from '#src/helpers/atomic'
import { ensureStateDir } from '#src/helpers/paths'

/**
 * A lock file that stops the panel and the offline CLI from doing the same exclusive work at once: a
 * restore, an off-site copy, a secrets write. A dead holder is detected by pid *and* start time, so a
 * recycled pid is not mistaken for a live one.
 */

/** How long a restore may hold the lock before another waits no longer on it. */
const STALE_AFTER_MS = 30 * 60_000
/** A copy off the machine may take its two full command timeouts, a day each. */
const COPY_STALE_AFTER_MS = 49 * 60 * 60_000

/** Absorbs the one-second granularity of a birth-time reading against the moment we recorded it. */
const BIRTH_TOLERANCE_MS = 2000

export interface LockRecord {
  pid: number
  startedAt: number
  action: string
  /** The holder's own birth time, where the platform reports one. */
  birthAt?: number | null
  /** A program the holder started for this work: it holds the lock too, for a holder killed before it. */
  child?: { pid: number, birthAt: number | null, until: number }
}

export interface RestoreLock {
  release: () => void
  /**
   * Names the program doing the work, which may outlive this process, and how long it may run. Past
   * that nobody waits for it: with its holder gone, nothing else would ever end the wait.
   */
  startedChild: (pid: number, timeoutMs: number) => void
  replaced?: LockRecord
}

function readRecord(file: string): LockRecord | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<LockRecord>
    if (typeof parsed.pid !== 'number' || typeof parsed.startedAt !== 'number')
      return null
    // `birthAt` must survive the read: it is the basis of the recycled-pid check.
    return {
      pid: parsed.pid,
      startedAt: parsed.startedAt,
      action: typeof parsed.action === 'string' ? parsed.action : 'restore',
      birthAt: typeof parsed.birthAt === 'number' ? parsed.birthAt : null,
      ...(typeof parsed.child?.pid === 'number' && typeof parsed.child.until === 'number' ? { child: { pid: parsed.child.pid, birthAt: typeof parsed.child.birthAt === 'number' ? parsed.child.birthAt : null, until: parsed.child.until } } : {}),
    }
  }
  catch {
    return null
  }
}

function olderThan(file: string, ms: number): boolean {
  const stat = fs.statSync(file, { throwIfNoEntry: false })
  return stat?.isFile() === true && Date.now() - stat.mtimeMs > ms
}

/** An exclusive write cut short leaves empty or truncated JSON: a new owner gets 30 seconds to finish. */
function isInterruptedWrite(file: string): boolean {
  if (!olderThan(file, 30_000))
    return false
  try {
    JSON.parse(fs.readFileSync(file, 'utf8'))
    return false
  }
  catch (error) {
    // Never reclaim a file on an I/O error.
    return error instanceof SyntaxError
  }
}

/**
 * Deletes an abandoned lock file so that one caller can create its own. Several may find the same dead
 * holder: each looks again while it alone may delete, so nobody deletes the lock another just took.
 */
function clearAbandoned(file: string, abandoned: () => boolean): void {
  const claim = `${file}.takeover`
  if (olderThan(claim, 30_000))
    fs.rmSync(claim, { force: true })
  try {
    fs.writeFileSync(claim, '', { flag: 'wx', mode: 0o600 })
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST')
      return
    throw error
  }
  try {
    if (abandoned())
      fs.rmSync(file, { force: true })
  }
  finally {
    fs.rmSync(claim, { force: true })
  }
}

/**
 * Is the recorded holder still the process that took it? Where no start time is available an alive
 * pid is taken as alive, erring towards not stealing a live lock.
 */
function isSameProcess(record: Pick<LockRecord, 'pid' | 'birthAt' | 'startedAt'>): boolean {
  try {
    process.kill(record.pid, 0)
  }
  catch (error) {
    // EPERM means the process exists but belongs to another user — still a live holder.
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
  const birth = processBirthSync(record.pid)
  if (birth === null)
    return true
  if (record.birthAt != null)
    return Math.abs(birth - record.birthAt) <= BIRTH_TOLERANCE_MS
  // An older record has no birth time: a pid born after the lock was taken is a different process.
  return birth <= record.startedAt + BIRTH_TOLERANCE_MS
}

export function processBirthSync(pid: number): number | null {
  try {
    // Linux: field 22 is the start time in clock ticks since boot, and `/proc/stat` has the boot time.
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8')
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
    const ticks = Number.parseFloat(fields[19] ?? '')
    if (!Number.isFinite(ticks))
      return null
    const boot = /^btime (\d+)$/m.exec(fs.readFileSync('/proc/stat', 'utf8'))?.[1]
    if (boot === undefined)
      return null
    // 100 ticks a second on every mainstream kernel build.
    return Number.parseInt(boot, 10) * 1000 + (ticks / 100) * 1000
  }
  catch {
    return null
  }
}

export function restoreLockHolder(hhDir: string): LockRecord | null {
  const existing = readRecord(path.join(hhDir, 'restore.lock'))
  return existing !== null && isLiveHolder(existing) ? existing : null
}

function isLiveHolder(record: LockRecord, staleAfterMs = STALE_AFTER_MS): boolean {
  const { child } = record
  const working = isSameProcess(record) || (child !== undefined && Date.now() <= child.until && isSameProcess({ ...child, startedAt: record.startedAt }))
  return working && Date.now() - record.startedAt <= staleAfterMs
}

/** Take the restore lock, or return its current holder (the caller reports, never queues). */
export function acquireRestoreLock(hhDir: string, action = 'restore'): RestoreLock | { heldBy: LockRecord } {
  return acquireStateLock(hhDir, 'restore.lock', action)
}

export type StateLockName = 'restore.lock' | 'run.lock' | 'shared-account.lock' | 'secrets.lock' | 'secret-names.lock' | 'backup-copy.lock'

/** The same lock for a write that takes milliseconds: waits for its turn, `null` when it never came. */
export function waitForStateLock(hhDir: string, name: StateLockName, action: string, waitMs: number): RestoreLock | null {
  const deadline = Date.now() + waitMs
  for (;;) {
    const lock = acquireStateLock(hhDir, name, action)
    if (!('heldBy' in lock))
      return lock
    if (Date.now() >= deadline)
      return null
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5)
  }
}

/** Independent locks for restores and for the short updates of run.json, a secrets file and the shared account. */
export function acquireStateLock(hhDir: string, name: StateLockName, action: string): RestoreLock | { heldBy: LockRecord } {
  const file = path.join(hhDir, name)
  const staleAfterMs = name === 'backup-copy.lock' ? COPY_STALE_AFTER_MS : STALE_AFTER_MS
  ensureStateDir(hhDir)

  const mine: LockRecord = { pid: process.pid, startedAt: Date.now(), action, birthAt: processBirthSync(process.pid) }
  const release = (): void => {
    const current = readRecord(file)
    if (current !== null && (current.pid !== mine.pid || current.startedAt !== mine.startedAt))
      return
    fs.rmSync(file, { force: true })
  }

  const existing = readRecord(file)
  if (existing !== null && isLiveHolder(existing, staleAfterMs))
    return { heldBy: existing }
  // The holder died, or has held it absurdly long.
  if (existing !== null) {
    clearAbandoned(file, () => {
      const current = readRecord(file)
      return current !== null && !isLiveHolder(current, staleAfterMs)
    })
  }
  else if (name !== 'restore.lock' && isInterruptedWrite(file)) {
    clearAbandoned(file, () => isInterruptedWrite(file))
  }

  try {
    // `wx` is the exclusion: creation fails atomically if the file exists.
    fs.writeFileSync(file, `${JSON.stringify(mine)}\n`, { flag: 'wx', mode: 0o600 })
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      // Somebody created it between our read and our write; their record is the answer.
      const holder = readRecord(file)
      return holder === null
        ? { heldBy: { pid: 0, startedAt: Date.now(), action: 'unreadable' } }
        : { heldBy: holder }
    }
    throw error
  }

  let released = false
  return {
    startedChild: (pid, timeoutMs) => {
      if (!released && readRecord(file)?.startedAt === mine.startedAt)
        writeFileAtomic(file, `${JSON.stringify({ ...mine, child: { pid, birthAt: processBirthSync(pid), until: Date.now() + timeoutMs } })}\n`, { mode: 0o600 })
    },
    release: () => {
      if (released)
        return
      released = true
      release()
    },
    ...(existing === null ? {} : { replaced: existing }),
  }
}
