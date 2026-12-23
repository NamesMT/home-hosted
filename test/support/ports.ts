import net from 'node:net'
import process from 'node:process'

/**
 * Each worker process holds one block of ports, below every OS's ephemeral range so no `listen(0)` lands
 * there. It holds the block by listening on its first port until it exits, so two vitest runs on one
 * machine never share one. Candidates are still probed: a crashed run may have left a panel behind.
 */
const BASE = 20_000
const BLOCK = 200
// 60 blocks end at 32000, under Linux's ephemeral floor.
const BLOCKS = 60
const first = Math.max(1, Number.parseInt(process.env.VITEST_POOL_ID ?? '1', 10) || 1) - 1

/** On `globalThis`: a module evaluated again in the same process must not claim a second block. */
const shared = globalThis as { hhTestPorts?: { block: Promise<number>, next: number } }

async function claimBlock(): Promise<number> {
  for (let tried = 0; tried < BLOCKS; tried++) {
    const start = BASE + ((first + tried) % BLOCKS) * BLOCK
    const held = await new Promise<boolean>((resolve) => {
      const holder = net.createServer().unref()
      holder.once('error', () => resolve(false))
      holder.listen({ port: start, host: '127.0.0.1', exclusive: true }, () => resolve(true))
    })
    if (held)
      return start
  }
  throw new Error(`every test port block from ${BASE} is held by another worker`)
}

function isFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = net.createServer()
    probe.once('error', () => resolve(false))
    probe.listen(port, '127.0.0.1', () => probe.close(() => resolve(true)))
  })
}

/** A port no other test is using, owned by this worker for the rest of the run. */
export async function testPort(): Promise<number> {
  const claim = shared.hhTestPorts ??= { block: claimBlock(), next: 1 }
  const start = await claim.block
  for (let tried = 1; tried < BLOCK; tried++) {
    const port = start + claim.next
    claim.next = claim.next + 1 >= BLOCK ? 1 : claim.next + 1
    if (await isFree(port))
      return port
  }
  throw new Error(`no free port left in this worker's block ${start}-${start + BLOCK - 1}`)
}
