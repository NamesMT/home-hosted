import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { writeFileAtomic } from '#src/helpers/atomic'
import { ensureStateDir } from '#src/helpers/paths'

/**
 * A lock file that stops two restores — the panel's and the offline CLI's alike — from writing the
 * same host at once. A dead holder is detected by pid *and* start time, so a recycled pid is not
 * mistaken for a live one.
 */

/** How long a restore may hold the lock before another waits no longer on it. */
const STALE_AFTER_MS = 30 * 60_000

/** Absorbs the one-second granularity of a birth-time reading against the moment we recorded it. */
const BIRTH_TOLERANCE_MS = 2000

export interface LockRecord {
  pid: number
  startedAt: number
  action: string
  /** The holder's own birth time, where the platform reports one. */
  birthAt?: number | null
}

export interface RestoreLock {
  release: () => void
  replaced?: LockRecord
}

function readRecord(file: string, recoverInterruptedWrite = false): LockRecord | null {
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
    }
  }
  catch (error) {
    // An interrupted exclusive write can leave empty or truncated JSON. Give a
    // new owner time to finish and never reclaim a file on an I/O error.
    if (recoverInterruptedWrite && error instanceof SyntaxError) {
      const stat = fs.statSync(file, { throwIfNoEntry: false })
      if (stat?.isFile() && Date.now() - stat.mtimeMs > 30_000)
        fs.rmSync(file, { force: true })
    }
    return null
  }
}

/**
 * Is the recorded holder still the process that took it? Where no start time is available an alive
 * pid is taken as alive, erring towards not stealing a live lock.
 */
function holderIsAlive(record: LockRecord): boolean {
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

function isLiveHolder(record: LockRecord): boolean {
  return holderIsAlive(record) && Date.now() - record.startedAt <= STALE_AFTER_MS
}

/** Take the restore lock, or return its current holder (the caller reports, never queues). */
export function acquireRestoreLock(hhDir: string, action = 'restore'): RestoreLock | { heldBy: LockRecord } {
  return acquireStateLock(hhDir, 'restore.lock', action)
}

/** Independent locks for restores and the short compare-and-update of run.json. */
export function acquireStateLock(hhDir: string, name: 'restore.lock' | 'run.lock', action: string): RestoreLock | { heldBy: LockRecord } {
  const file = path.join(hhDir, name)
  ensureStateDir(hhDir)

  const mine: LockRecord = { pid: process.pid, startedAt: Date.now(), action, birthAt: processBirthSync(process.pid) }
  const release = (): void => {
    const current = readRecord(file)
    if (current !== null && (current.pid !== mine.pid || current.startedAt !== mine.startedAt))
      return
    fs.rmSync(file, { force: true })
  }

  const existing = readRecord(file, name === 'run.lock')
  if (existing !== null) {
    if (isLiveHolder(existing))
      return { heldBy: existing }
    // The holder died, or has held it absurdly long: take it over, and say so.
    writeFileAtomic(file, `${JSON.stringify(mine)}\n`, { mode: 0o600 })
    return { release, replaced: existing }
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
    release: () => {
      if (released)
        return
      released = true
      release()
    },
  }
}
