import { createHash } from 'node:crypto'

/** Identify the exact configuration returned by the API before replacing it. */
export function configTag(value: object): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 32)
}
