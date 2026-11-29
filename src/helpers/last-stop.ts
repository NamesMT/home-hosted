import path from 'node:path'
import { type } from 'arktype'
import { writeFileAtomic } from '#src/helpers/atomic'
import { readStateFile } from '#src/helpers/config-text'
import { hhDir } from '#src/helpers/paths'
import { lazy } from '#src/shared/lazy'

/**
 * How the panel last stopped, so `status` can tell "you stopped it" from "it died and the next start
 * tidied up". Only a deliberate stop writes it; a killed panel is still signalled by a stale record.
 */
const lastStopSchema = lazy(() => type({
  at: 'number',
  reason: '"down"',
}))

export type LastStop = typeof lastStopSchema.infer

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
    const parsed = lastStopSchema(JSON.parse(readStateFile(lastStopPath)) as unknown)
    return parsed instanceof type.errors ? null : parsed
  }
  catch {
    return null
  }
}
