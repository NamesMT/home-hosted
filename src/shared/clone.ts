import { isRecord } from './shape'

/**
 * A deep copy that unwraps a reactive proxy at **every** level — `structuredClone(toRaw(x))` does not,
 * since a rebuilt list holds proxies inside the raw array. Non-plain values other than `Date` pass by reference.
 */
export function clonePlain<T>(value: T): T {
  return walk(value) as T
}

function walk(value: unknown): unknown {
  if (Array.isArray(value))
    return value.map(entry => walk(entry))
  if (value instanceof Date)
    return new Date(value.getTime())
  if (isRecord(value)) {
    const copy: Record<string, unknown> = {}
    for (const [key, member] of Object.entries(value))
      copy[key] = walk(member)
    return copy
  }
  return value
}
