import { type } from 'arktype'
import { lazy } from '#src/shared/lazy'

/**
 * Query values parsed at the boundary: anything outside the accepted spellings or bounds is a
 * `400 INVALID_INPUT`, never a silent default. `yes`/`no`/`on`/`off` are refused deliberately.
 */

/** A flag: `0`, `1`, `true` or `false`, parsed to a boolean. */
export const booleanParam = lazy(() => type('"0" | "1" | "true" | "false"').pipe(value => value === '1' || value === 'true'))

/** A whole decimal integer within `min`–`max`, parsed to a number; out of bounds is refused, not clamped. */
export function integerParam(min: number, max: number) {
  return lazy(() => type('string.integer.parse').pipe(type(`${min} <= number <= ${max}`)))
}
