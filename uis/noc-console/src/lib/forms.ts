import { readSeconds } from '@shared/ui-format'

/** Shared, so both UIs' server forms read the same repair and the same guard. */
export { repairNumbers } from '@shared/form-repair'

/**
 * The seconds an `<input>` reports, as a number. A cleared box reports `''`, and `Number('')` is
 * `0`, so it reads as `NaN` instead: callers treat that as "nothing decided here".
 */
export function secondsOf(event: Event): number {
  return readSeconds((event.target as HTMLInputElement).value)
}
