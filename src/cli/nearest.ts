/** No suggestion further than this, however long the word — see the bound in `nearestWord`. */
const ABSOLUTE_BOUND = 2

/** The nearest word to a typo by capped Levenshtein distance, or null: an unrelated suggestion is worse than none. */
export function nearestWord(input: string, candidates: readonly string[]): string | null {
  if (candidates.length === 0)
    return null

  const distance = (a: string, b: string): number => {
    let previous = Array.from({ length: b.length + 1 }, (_, i) => i)
    for (let i = 1; i <= a.length; i += 1) {
      const current = [i]
      for (let j = 1; j <= b.length; j += 1) {
        const substitution = previous[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1)
        current[j] = Math.min(current[j - 1]! + 1, previous[j]! + 1, substitution)
      }
      previous = current
    }
    return previous[b.length]!
  }

  const best = candidates
    .map(name => ({ name, d: distance(input.toLowerCase(), name.toLowerCase()) }))
    .sort((left, right) => left.d - right.d || left.name.localeCompare(right.name))[0]

  if (best === undefined)
    return null
  // Proportional *and* absolute bounds: short option names share prefixes (`no-open`/`no-yes`), so half
  // the shorter word alone lets an unrelated flag through.
  const proportional = Math.floor(Math.min(input.length, best.name.length) / 2)
  const allowed = Math.min(proportional, ABSOLUTE_BOUND)
  return best.d <= allowed ? best.name : null
}
