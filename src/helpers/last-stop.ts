import path from 'node:path'
import { writeFileAtomic } from '#src/helpers/atomic'
import { readStateFile } from '#src/helpers/config-text'
import { hhDir } from '#src/helpers/paths'
import { isRecord } from '#src/shared/shape'

/**
 * How the panel last stopped, so `status` can tell "you stopped it" from "it died and the next start
 * tidied up". Only a deliberate stop writes it; a killed panel is still signalled by a stale record.
 */
export interface LastStop {
  at: number
  reason: 'down'
}

const lastStopPath = path.join(hhDir, '.last-stop.json')

/** Records a deliberate stop. Best-effort: a missing marker only costs `status` one detail. */
export function recordCleanStop(at = Date.now()): void {
  try {
    writeFileAtomic(lastStopPath, `${JSON.stringify({ at, reason: 'down' }, null, 2)}\n`, { mode: 0o600 })
  }
  catch {
  }
}

export function readLastStop(): LastStop | null {
  try {
    // By hand: `down` and `restart` import this, and the schema engine costs more than their own work.
    const parsed: unknown = JSON.parse(readStateFile(lastStopPath))
    return isRecord(parsed) && typeof parsed.at === 'number' && parsed.reason === 'down' ? { at: parsed.at, reason: 'down' } : null
  }
  catch {
    return null
  }
}
