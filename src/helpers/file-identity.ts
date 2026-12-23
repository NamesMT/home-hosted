import type fs from 'node:fs'

/** Tells a rotated file from the new one at its path. `ino` is 0 on some Windows filesystems; the birth time serves there. */
export function identityOf(stats: fs.Stats): number {
  return stats.ino === 0 ? stats.birthtimeMs : stats.ino
}
