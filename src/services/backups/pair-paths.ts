/** Pairs the paths of one machine with those of another, where the home folder or a drive may be named otherwise. */

/** How many trailing names two paths share, whichever system wrote them. */
function sharedTail(a: string, b: string): number {
  const [left, right] = [a, b].map(each => each.split(/[\\/]+/).filter(Boolean).reverse())
  let same = 0
  while (same < left!.length && left![same] === right![same])
    same += 1
  return same
}

/**
 * By the most trailing names in common, each used once: `/home/a/x/data` is `/home/b/x/data`, not
 * `/home/b/data`. Two that fit equally well are left out, because a wrong pair overwrites a folder.
 */
export function pairByTail<A extends { path: string }, B extends { path: string }>(left: readonly A[], right: readonly B[]): Map<A, B> {
  const pairs = new Map<A, B>()
  const candidates = left.flatMap(a => right.map(b => ({ a, b, tail: a.path === b.path ? Infinity : sharedTail(a.path, b.path) }))).filter(({ tail }) => tail > 0)
  const taken = new Set<A | B>()
  for (const tail of [...new Set(candidates.map(candidate => candidate.tail))].sort((x, y) => y - x)) {
    const open = candidates.filter(candidate => candidate.tail === tail && !taken.has(candidate.a) && !taken.has(candidate.b))
    for (const { a, b } of open) {
      if (open.filter(other => other.a === a || other.b === b).length === 1)
        pairs.set(a, b)
      taken.add(a).add(b)
    }
  }
  return pairs
}
