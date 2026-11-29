import type { EntryState } from '#src/shared/contracts'
import fs from 'node:fs'
import path from 'node:path'
import { type } from 'arktype'
import { writeFileAtomic } from '#src/helpers/atomic'
import { logger } from '#src/helpers/logger'
import { entryStateSchema } from '#src/shared/contracts'

/**
 * The runtime the panel must remember across its own restarts: the spent retry budget and whether a
 * `runOnce` bootstrap ran. In memory only, a restart reset a crash loop's `maxRetries`.
 */

export function entryStatePath(dir: string, id: string): string {
  return path.join(dir, `${id}.run.json`)
}

export function readEntryState(file: string): EntryState | null {
  try {
    const parsed = entryStateSchema(JSON.parse(fs.readFileSync(file, 'utf8')))
    return parsed instanceof type.errors ? null : parsed
  }
  catch {
    return null
  }
}

/** `path:code` pairs already warned about, so a read-only disk logs once per file, not once per save. */
const warned = new Set<string>()

/** Best effort, like history: no state file must never stop supervision. False when the write failed. */
export function writeEntryState(file: string, state: EntryState): boolean {
  try {
    writeFileAtomic(file, `${JSON.stringify(state)}\n`)
    return true
  }
  catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? 'unknown'
    const key = `${file}:${code}`
    if (!warned.has(key)) {
      warned.add(key)
      logger.warn(`could not save ${path.basename(file)} (${code}): the retry budget and pending load will not survive a panel restart`)
    }
    return false
  }
}

export function clearEntryState(file: string): void {
  fs.rmSync(file, { force: true })
}
