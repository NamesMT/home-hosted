import fs from 'node:fs'

/** Tells a rotated file from the new one at its path. `ino` is 0 on some Windows filesystems; the birth time serves there. */
export function identityOf(stats: fs.Stats): number {
  return stats.ino === 0 ? stats.birthtimeMs : stats.ino
}

/**
 * What must change for a file to be re-read. `ctimeMs` is included because some filesystems keep
 * `mtime` to the second, where a same-size rewrite in the same second would otherwise be invisible.
 */
export function fileStatKey(file: string): string {
  try {
    const stats = fs.statSync(file)
    return `${stats.mtimeMs}:${stats.ctimeMs}:${stats.size}`
  }
  catch {
    return 'missing'
  }
}
