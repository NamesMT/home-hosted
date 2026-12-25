import type { ArchiveStore } from '#src/services/backups/archives'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { isProcessAlive } from '#src/providers/port'
import { isAutomatic, isManual, SUFFIX } from '#src/services/backups/archives'

/** What leaves the archive directory: archives past their limit, and the debris of runs that were killed. */

/** A staging tree's name, carrying the owning pid so a later run can tell dead debris from a live capture. */
export function stagingDirName(kind: 'staging' | 'restore' | 'test'): string {
  return `.${kind}-${process.pid}-${Date.now()}`
}

/** The pid a staging directory belongs to, or null — a name with no pid is never guessed at. */
function stagingOwner(name: string): number | null {
  const match = /^\.[a-z]+-(\d+)-\d+$/.exec(name)
  if (match === null)
    return null
  const pid = Number.parseInt(match[1]!, 10)
  return Number.isInteger(pid) && pid > 0 ? pid : null
}

/**
 * Drops the oldest archives past their own limit: `schedule.keep` for automatic ones, `keep` for
 * the rest, so a scheduled pass never prunes a hand-taken archive.
 */
export function pruneArchives(archives: ArchiveStore, keep: { automatic: number, manual: number }, isHeld: (name: string) => boolean): void {
  const files = archives.list()
  const automatic = files.filter(isAutomatic)
  const manual = files.filter(isManual)

  // One being sent stays until the next prune: Windows cannot delete it, and elsewhere its copy would fail.
  for (const file of [...automatic.slice(keep.automatic), ...manual.slice(keep.manual)]) {
    if (!isHeld(file.name))
      archives.remove(file.name)
  }
  sweepPartials(archives.directory)
}

/**
 * An archive killed mid-write leaves its `.<name>.partial` behind (`createZip` renames only on
 * success). An hour old is never a write in progress — a live one keeps touching its mtime.
 */
function sweepPartials(dir: string, now = Date.now()): void {
  let names: string[] = []
  try {
    names = fs.readdirSync(dir)
  }
  catch {
    return
  }
  for (const name of names.filter(entry => entry.startsWith('.') && entry.endsWith(`${SUFFIX}.partial`))) {
    const file = path.join(dir, name)
    try {
      if (now - fs.statSync(file).mtimeMs > 60 * 60_000)
        fs.rmSync(file, { force: true })
    }
    catch {
      // gone already, or not ours to remove
    }
  }
}

/**
 * Reclaims staging trees (capture, restore or test) a killed run left behind, where no `catch` ran. The
 * owner's pid decides, never an age: another live run's tree is a capture in progress.
 */
export function sweepStaging(dir: string): void {
  let names: string[]
  try {
    names = fs.readdirSync(dir)
  }
  catch {
    return
  }

  for (const name of names) {
    const owner = stagingOwner(name)
    if (owner === null || owner === process.pid || isProcessAlive(owner))
      continue
    try {
      fs.rmSync(path.join(dir, name), { recursive: true, force: true })
    }
    catch {
      // A tree this process may not remove is the next run's attempt, not a backup failure.
    }
  }
}
