import type { ArchiveStore } from '#src/services/backups/archives'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { logger } from '#src/helpers/logger'
import { ensureStateDir } from '#src/helpers/paths'
import { processLiveness } from '#src/providers/port'
import { isAutomatic, isManual, SUFFIX } from '#src/services/backups/archives'
import { errorMessage } from '#src/shared/error-message'

/** What leaves the archive directory: archives past their limit, and the debris of runs that were killed. */

const live = new Set<string>()
let made = 0

/**
 * A new staging tree, readable by this user alone: it holds an archive's content unencrypted. One still
 * there when this process exits goes with it.
 */
export function makeStaging(dir: string, kind: 'staging' | 'restore' | 'test'): string {
  const staging = path.join(dir, `.${kind}-${process.pid}-${Date.now()}${made++}`)
  ensureStateDir(dir)
  fs.mkdirSync(staging, { mode: 0o700 })
  if (live.size === 0)
    process.once('exit', removeLive)
  live.add(staging)
  return staging
}

function removeLive(): void {
  for (const staging of live) {
    try {
      removeTree(staging)
    }
    catch {
      // The next run's sweep tries again.
    }
  }
}

/** Why the tree could not be removed, or `null`. */
export async function removeStaging(staging: string): Promise<string | null> {
  try {
    // Off the event loop, for a large tree; the other way is for what this one cannot remove.
    await fs.promises.rm(staging, { recursive: true, force: true }).catch(() => removeTree(staging))
    return null
  }
  catch (error) {
    const problem = `could not remove the temporary folder ${staging}: ${errorMessage(error)}`
    logger.warn(problem)
    return problem
  }
  finally {
    live.delete(staging)
    if (live.size === 0)
      process.removeListener('exit', removeLive)
  }
}

/** A copied folder keeps its mode, and nothing can be removed from a read-only one. */
function removeTree(root: string): void {
  try {
    fs.rmSync(root, { recursive: true, force: true })
  }
  catch (error) {
    // Through a link, the modes of something else would change.
    if (!fs.lstatSync(root).isDirectory())
      throw error
    const unlock = (dir: string): void => {
      fs.chmodSync(dir, 0o700)
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.isDirectory())
          unlock(path.join(dir, entry.name))
      }
    }
    unlock(root)
    fs.rmSync(root, { recursive: true, force: true })
  }
}

/** The pid in a staging tree's name and when it was made, which tell dead debris from a live capture, or null — a name with no pid is never guessed at. */
function stagingOwner(name: string): { pid: number, madeAt: number } | null {
  const match = /^\.[a-z]+-(\d+)-(\d+)$/.exec(name)
  if (match === null)
    return null
  const pid = Number.parseInt(match[1]!, 10)
  return Number.isInteger(pid) && pid > 0 ? { pid, madeAt: Number(match[2]!.slice(0, 13)) } : null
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
export async function sweepStaging(dir: string): Promise<void> {
  let names: string[]
  try {
    names = fs.readdirSync(dir)
  }
  catch {
    return
  }

  for (const name of names) {
    const owner = stagingOwner(name)
    const tree = path.join(dir, name)
    if (owner === null || live.has(tree))
      continue
    // Our own pid on a tree that is not ours: an earlier process had it, as in a container.
    if (owner.pid !== process.pid && ['live', 'unknown'].includes(await processLiveness(owner.pid, owner.madeAt)))
      continue
    try {
      removeTree(tree)
    }
    catch {
      // A tree this process may not remove is the next run's attempt, not a backup failure.
    }
  }
}
