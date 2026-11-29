import { isRecord } from './shape'

/**
 * Repairs a form whose numeric boxes were emptied before it is diffed against live config. A cleared
 * `v-model.number` box writes `''`, which would fail the whole patch; it falls back to the live value.
 */
function isEmptied(value: unknown): boolean {
  return value === '' || value === null || value === undefined || (typeof value === 'number' && Number.isNaN(value))
}

/** In place, recursively; only a slot the live config holds a number in is repaired. */
export function repairNumbers<T extends Record<string, unknown>>(next: T, current: Record<string, unknown>): T {
  for (const [key, value] of Object.entries(next)) {
    const live = current[key]

    if (live === undefined)
      continue

    if (isEmptied(value)) {
      if (typeof live === 'number' && Number.isFinite(live))
        (next as Record<string, unknown>)[key] = live
      continue
    }

    if (Array.isArray(value)) {
      // A list of objects (DDNS domains) is repaired element-wise.
      if (Array.isArray(live)) {
        for (const [index, entry] of value.entries()) {
          const liveEntry = live[index]
          if (isRecord(entry) && isRecord(liveEntry))
            repairNumbers(entry, liveEntry)
        }
      }
      continue
    }

    if (isRecord(value))
      repairNumbers(value, isRecord(live) ? live : {})
  }
  return next
}
