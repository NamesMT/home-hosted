import net from 'node:net'
import process from 'node:process'

/**
 * Each vitest worker gets its own block below every OS's ephemeral range, so no `listen(0)` lands there.
 * Candidates are still probed, so a port a crashed run left behind is skipped.
 */
const BASE = 20_000
const BLOCK = 400
// 30 blocks end at 32000, under Linux's ephemeral floor; a larger pool wraps rather than crossing it.
const worker = ((Math.max(1, Number.parseInt(process.env.VITEST_POOL_ID ?? '1', 10) || 1) - 1) % 30) + 1
const start = BASE + (worker - 1) * BLOCK
let next = start

function isFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = net.createServer()
    probe.once('error', () => resolve(false))
    probe.listen(port, '127.0.0.1', () => probe.close(() => resolve(true)))
  })
}

/** A port no other test is using, owned by this worker for the rest of the run. */
export async function testPort(): Promise<number> {
  for (let tried = 0; tried < BLOCK; tried++) {
    const port = next
    next = next + 1 >= start + BLOCK ? start : next + 1
    if (await isFree(port))
      return port
  }
  throw new Error(`no free port left in this worker's block ${start}-${start + BLOCK - 1}`)
}
