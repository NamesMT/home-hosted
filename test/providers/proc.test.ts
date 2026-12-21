import { spawn } from 'node:child_process'
import process from 'node:process'
import { afterEach, describe, expect, it } from 'vitest'
import { processCarriesServerId, ProcessSampler, processTreeOwners, treeCpuUsedSeconds } from '#src/providers/proc'

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

/** macOS ps returns an instantaneous CPU percentage, so only delta-computing platforms lack a first baseline. */
const computesCpuFromDelta = process.platform !== 'darwin'

describe('process sampler', () => {
  it('separates a nanny from its descendants in the same sample and preserves the total', async () => {
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
    try {
      await new Promise(resolve => child.once('spawn', resolve))
      const sampler = new ProcessSampler(1000)
      const roots = new Set([process.pid])
      const now = Date.now()
      const first = (await sampler.sampleMany([process.pid], now, roots)).get(process.pid)!
      expect(first.nanny?.processes).toBe(1)
      expect(first.application!.processes).toBeGreaterThanOrEqual(1)
      expect(first.application!.processes + 1).toBe(first.processes)
      expect(first.application!.rssBytes + first.nanny!.rssBytes).toBe(first.rssBytes)
      if (computesCpuFromDelta) {
        expect(first.application!.cpuPercent).toBeNull()
        expect(first.nanny!.cpuPercent).toBeNull()
      }
      expect((await sampler.sampleMany([process.pid], now, roots)).get(process.pid)).toEqual(first)
      expect(await sampler.sample(process.pid, now)).not.toHaveProperty('nanny')
      const next = (await sampler.sampleMany([process.pid], now + 2000, roots)).get(process.pid)!
      expect(next.application!.cpuPercent! + next.nanny!.cpuPercent!).toBeCloseTo(next.cpuPercent!, 0)
    }
    finally {
      child.kill()
    }
  })

  it('reports the tree of the current process', async () => {
    const sampler = new ProcessSampler()
    const sample = await sampler.sample(process.pid)

    expect(sample).not.toBeNull()
    expect(sample!.rssBytes).toBeGreaterThan(1024 * 1024)
    expect(sample!.processes).toBeGreaterThanOrEqual(1)
    if (computesCpuFromDelta) {
      expect(sample!.cpuPercent).toBeNull()
    }
    else {
      expect(sample!.cpuPercent).toBeGreaterThanOrEqual(0)
    }
  })

  it('computes cpu percent between two samples', async () => {
    const sampler = new ProcessSampler()
    await sampler.sample(process.pid)

    // Spin until the sampler reports, not for a fixed time: Windows updates CPU counters on a coarse tick.
    let spin = 0
    const deadline = Date.now() + 5000
    let second = await sampler.sample(process.pid)
    while ((second!.cpuPercent === null || second!.cpuPercent === 0) && Date.now() < deadline) {
      const until = Date.now() + 60
      while (Date.now() < until) spin += Math.sqrt(spin + 1)
      second = await sampler.sample(process.pid)
    }

    expect(second!.cpuPercent, `the sampler reported no CPU time for this tree after spinning (spin=${Math.round(spin)})`).not.toBeNull()
    expect(second!.cpuPercent!, 'the CPU counters did not advance while this process spun').toBeGreaterThan(0)
  })

  it('returns null for a process that does not exist', async () => {
    const sampler = new ProcessSampler()
    expect(await sampler.sample(999_999_999)).toBeNull()
  })

  it('samples many roots in one pass', async () => {
    const sampler = new ProcessSampler()
    const samples = await sampler.sampleMany([process.pid, 999_999_999])
    expect(samples.size).toBe(2)
    expect(samples.get(process.pid)).not.toBeNull()
    expect(samples.get(999_999_999)).toBeNull()
  })

  it('drops its cpu baseline when forgotten', async () => {
    const sampler = new ProcessSampler()
    await sampler.sample(process.pid)
    await sleep(30)
    sampler.forget(process.pid)
    const after = await sampler.sample(process.pid)
    if (computesCpuFromDelta)
      expect(after!.cpuPercent).toBeNull()
    else
      expect(after!.cpuPercent).toBeGreaterThanOrEqual(0)
  })
})

describe('a process sampler left idle', () => {
  it.skipIf(!computesCpuFromDelta)('re-baselines after a long gap instead of dividing by it', async () => {
    const sampler = new ProcessSampler()
    const start = Date.now()
    await sampler.sample(process.pid, start)
    const later = start + 2 * 60 * 60 * 1000
    expect((await sampler.sample(process.pid, later))!.cpuPercent, 'no window this scan can stand for').toBeNull()
    expect((await sampler.sample(process.pid, later + 5000))!.cpuPercent).not.toBeNull()
  })

  it('forgets a forgotten root once no scan lists it', async () => {
    const sampler = new ProcessSampler()
    sampler.forget(999_999_999)
    await sampler.sampleMany([process.pid])
    expect((sampler as unknown as { forgotten: Set<number> }).forgotten.has(999_999_999)).toBe(false)
  })
})

describe('processCarriesServerId', () => {
  const children: ReturnType<typeof spawn>[] = []

  afterEach(() => {
    for (const child of children.splice(0)) {
      if (child.pid !== undefined)
        child.kill('SIGKILL')
    }
  })

  it.runIf(process.platform !== 'win32')('recognizes the marker the supervisor handed a child', async () => {
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
      stdio: 'ignore',
      env: { ...process.env, HHOSTED_SERVER_ID: 'probe-demo' },
    })
    children.push(child)
    if (child.pid === undefined)
      throw new Error('no pid')
    await sleep(150)

    expect(await processCarriesServerId(child.pid, 'probe-demo')).toBe(true)
    expect(await processCarriesServerId(child.pid, 'someone-else')).toBe(false)
  })

  it('says no when there is no process to ask', async () => {
    expect(await processCarriesServerId(2 ** 30, 'web')).toBe(false)
  })
})

describe('processTreeOwners', () => {
  const children: ReturnType<typeof spawn>[] = []

  afterEach(() => {
    for (const child of children.splice(0)) {
      if (child.pid !== undefined)
        child.kill('SIGKILL')
    }
  })

  it('includes a grandchild, which is where a wrapped server actually listens', async () => {
    const parent = spawn(process.execPath, [
      '-e',
      'const { spawn } = require("node:child_process");const c = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });console.log(c.pid);setInterval(() => {}, 1000)',
    ], { stdio: ['ignore', 'pipe', 'ignore'] })
    children.push(parent)
    if (parent.pid === undefined)
      throw new Error('no pid')

    const grandchild = await new Promise<number>((resolve, reject) => {
      parent.stdout!.once('data', (chunk: { toString: () => string }) => resolve(Number.parseInt(chunk.toString().trim(), 10)))
      parent.once('error', reject)
    })
    children.push({ kill: () => process.kill(grandchild, 'SIGKILL') } as unknown as ReturnType<typeof spawn>)

    const owners = await processTreeOwners([parent.pid])
    expect(owners.has(parent.pid)).toBe(true)
    expect(owners.has(grandchild)).toBe(true)
    expect(
      owners.has(process.pid),
      `the tree walk reported this test's own process (pid ${process.pid}) as a descendant of pid ${parent.pid}`,
    ).toBe(false)
  })

  it('attributes a grandchild to the root that owns it', async () => {
    const parent = spawn(process.execPath, [
      '-e',
      'const { spawn } = require("node:child_process");const c = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });console.log(c.pid);setInterval(() => {}, 1000)',
    ], { stdio: ['ignore', 'pipe', 'ignore'] })
    children.push(parent)
    if (parent.pid === undefined)
      throw new Error('no pid')

    const grandchild = await new Promise<number>((resolve, reject) => {
      parent.stdout!.once('data', (chunk: { toString: () => string }) => resolve(Number.parseInt(chunk.toString().trim(), 10)))
      parent.once('error', reject)
    })
    children.push({ kill: () => process.kill(grandchild, 'SIGKILL') } as unknown as ReturnType<typeof spawn>)

    const owners = await processTreeOwners([parent.pid])
    expect(owners.get(parent.pid)).toBe(parent.pid)
    expect(owners.get(grandchild), 'the descendant that holds the port belongs to this root').toBe(parent.pid)
  })
})

/** The burner must be spawned by the root, not this test: a sibling is not in the tree and proves nothing. */
describe('process sampler across a changing tree', () => {
  const trees: ReturnType<typeof spawn>[] = []

  afterEach(() => {
    for (const child of trees.splice(0)) {
      if (child.pid !== undefined) {
        try {
          child.kill('SIGKILL')
        }
        catch {
          // Already gone.
        }
      }
    }
  })

  function rootWithChild(childSource: string, delayMs = 0) {
    const script = `
      const { spawn } = require('node:child_process')
      setTimeout(() => {
        const burner = spawn(process.execPath, ['-e', ${JSON.stringify(childSource)}], { stdio: 'ignore' })
        burner.once('spawn', () => process.send('spawned'))
        burner.once('exit', () => process.send('exited'))
      }, ${delayMs})
      setInterval(() => {}, 1000)
    `
    const child = spawn(process.execPath, ['-e', script], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] })
    trees.push(child)
    // Register both signals up front. Startup can take longer than a fixed sample delay on CI.
    const signal = (phase: string) => new Promise<void>((resolve) => {
      child.on('message', (message) => {
        if (message === phase)
          resolve()
      })
    })
    return { pid: child.pid!, spawned: signal('spawned'), exited: signal('exited') }
  }

  it.skipIf(process.platform === 'win32')('keeps reporting cpu after a busy child exits the tree', async () => {
    // The tree shrinks between samples while the root stays alive.
    const root = rootWithChild('const end = Date.now() + 1500; while (Date.now() < end);')
    const sampler = new ProcessSampler()
    await sampler.sample(root.pid)

    await root.spawned
    const whileBurning = await sampler.sample(root.pid)
    expect(whileBurning).not.toBeNull()
    expect(whileBurning!.processes, 'the burner must be counted inside the tree').toBe(2)

    // The root must still report CPU after its child exits.
    await root.exited
    const afterExit = await sampler.sample(root.pid)
    expect(afterExit, 'the root outlived its child').not.toBeNull()
    expect(afterExit!.processes, 'the tree is the root alone again').toBe(1)
    expect(
      afterExit!.cpuPercent,
      'the root is still alive after the tree shrank',
    ).not.toBeNull()
  }, 30_000)

  it.skipIf(process.platform === 'win32')('does not count a new child\'s whole lifetime as one interval', async () => {
    // The child spawns only after the first sample, and has banked ~1 s of CPU by the second.
    const root = rootWithChild('const end = Date.now() + 4000; while (Date.now() < end);', 700)
    const sampler = new ProcessSampler()
    await sampler.sample(root.pid)

    await sleep(1500)
    const sample = await sampler.sample(root.pid)
    expect(sample).not.toBeNull()
    expect(sample!.cpuPercent, 'the new child is in the tree').not.toBeNull()
    expect(
      sample!.cpuPercent,
      'a single burner cannot account for more than one core of this window',
    ).toBeLessThan(150)
  }, 30_000)
})

/** Fed maps directly: whether the bugs appear depends on which pids each scan saw, which a live scan cannot fix. */
describe('treeCpuUsedSeconds', () => {
  it('ignores a recycled pid, whose counter restarted lower', () => {
    const previous = new Map([[100, 10], [101, 50]])
    const next = new Map([[100, 10.2], [101, 0.3]])
    expect(treeCpuUsedSeconds(previous, next, [100, 101])).toBeCloseTo(0.2)
  })

  it('charges a tree that is entirely new only what it accrued, never the previous total', () => {
    expect(treeCpuUsedSeconds(new Map([[100, 5]]), new Map([[100, 5], [200, 3]]), [200])).toBe(3)
  })

  it('reports no reading when the tree it was asked about is gone', () => {
    expect(treeCpuUsedSeconds(new Map([[100, 5]]), new Map(), [100])).toBeNull()
  })

  it('returns zero, not null, when the tree is alive and simply idle', () => {
    expect(treeCpuUsedSeconds(new Map([[100, 5]]), new Map([[100, 5]]), [100])).toBe(0)
  })

  it('does not charge the tree for a pid outside it', () => {
    const previous = new Map([[100, 1], [999, 100]])
    const next = new Map([[100, 1.5], [999, 200]])
    expect(treeCpuUsedSeconds(previous, next, [100])).toBeCloseTo(0.5)
  })
})

describe('process scans shared between samplers', () => {
  it('lets samplers that opt in share one scan, and keeps ownership lookups fresh', async () => {
    const { ProcessSampler, forgetProcessScan, processScanCount, processTreeOwners } = await import('#src/providers/proc')
    forgetProcessScan()
    const before = processScanCount()

    const [a, b] = await Promise.all([new ProcessSampler(1000).sample(process.pid), new ProcessSampler(1000).sample(process.pid)])
    expect(a?.rssBytes).toBeGreaterThan(0)
    expect(b?.rssBytes).toBeGreaterThan(0)
    expect(processScanCount() - before, 'one scan for both').toBe(1)

    await processTreeOwners([process.pid])
    expect(processScanCount() - before).toBe(2)
  })

  it('answers its last reading, not a zero, when handed the scan it already used', async () => {
    const { ProcessSampler, forgetProcessScan } = await import('#src/providers/proc')
    forgetProcessScan()
    const sampler = new ProcessSampler(1000)
    const first = await sampler.sample(process.pid)
    const again = await sampler.sample(process.pid)
    expect(again).toEqual(first)
  })
})
