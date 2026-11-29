import type { EntryState } from '#src/shared/contracts'
import fs from 'node:fs'
import path from 'node:path'
import { type } from 'arktype'
import { writeFileAtomic } from '#src/helpers/atomic'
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

export function writeEntryState(file: string, state: EntryState): void {
  try {
    writeFileAtomic(file, `${JSON.stringify(state)}\n`)
  }
  catch {
    // Best effort, like history: no state file must never stop supervision.
  }
}

export function clearEntryState(file: string): void {
  fs.rmSync(file, { force: true })
}
