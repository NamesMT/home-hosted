import type { Entry } from '#src/services/supervisor/entry'
import { describe, expect, it, vi } from 'vitest'

/** portAccepts is a gate the test opens by hand, so the interleaving is deterministic rather than a race. */
const gate = vi.hoisted(() => {
  let open: () => void = () => {}
  let release: Promise<void> = Promise.resolve()
  return {
    result: true,
    hold(): void {
      release = new Promise<void>((resolve) => { open = resolve })
    },
    async pass(): Promise<void> { await release },
    open(): void { open() },
  }
})

vi.mock('#src/services/supervisor/port-preflight', async (importOriginal) => {
  const original = await importOriginal<typeof import('#src/services/supervisor/port-preflight')>()
  return {
    ...original,
    portAccepts: async () => {
      await gate.pass()
      return gate.result
    },
  }
})

const { awaitReadiness, probeEntry, endProcessReadings } = await import('#src/services/supervisor/health')

function makeEntry(port: number): Entry {
  return {
    config: { id: 'web', port, health: { enabled: false, intervalMs: 1000, timeoutMs: 100 } },
    status: 'stopped',
    portState: 'unknown',
    runToken: 0,
    pendingRestart: null,
    lastOccupancyProbeAt: 0,
    lastProbeAt: 0,
    probing: false,
  } as unknown as Entry
}

const ctx = {} as never

describe('the occupancy probe across a run', () => {
  it('drops occupancy on exit and samples the stopped port on the next tick', async () => {
    const entry = makeEntry(45505)
    gate.result = true
    await probeEntry(ctx, entry, 20_000)
    expect(entry.portState).toBe('in-use')

    endProcessReadings(entry)
    expect(entry.portState).toBe('unknown')
    gate.result = false
    await probeEntry(ctx, entry, 20_100)
    expect(entry.portState).toBe('free')
  })

  it('does not restore a dead listener when readiness completes after exit', async () => {
    const entry = makeEntry(45506)
    entry.status = 'starting'
    entry.config.health.startTimeoutMs = 5000
    const child = {} as NonNullable<Entry['child']>
    entry.child = child
    gate.result = true
    gate.hold()
    const ready = awaitReadiness({ isDisposed: () => false, log: vi.fn(), publishServer: vi.fn() } as never, entry, child)
    entry.child = null
    entry.status = 'crashed'
    endProcessReadings(entry)
    gate.open()
    await ready
    expect(entry.portState).toBe('unknown')
    expect(entry.status).toBe('crashed')
  })

  it('does not write its answer onto a newer run', async () => {
    const entry = makeEntry(45501)
    gate.result = false
    gate.hold()
    const probe = probeEntry(ctx, entry, 20_000)

    entry.runToken += 1
    entry.status = 'running'
    gate.open()
    await probe

    expect(entry.portState, 'the old run must not stamp the new one').toBe('unknown')
  })

  it('does not write an answer for a port the config no longer names', async () => {
    const entry = makeEntry(45503)
    gate.result = false
    gate.hold()
    const probe = probeEntry(ctx, entry, 20_000)
    entry.config.port = 45504
    gate.open()
    await probe
    expect(entry.portState).toBe('unknown')
  })

  it('still records the answer for the run it belongs to', async () => {
    const entry = makeEntry(45502)
    gate.result = true
    gate.open()
    await probeEntry(ctx, entry, 20_000)
    expect(entry.portState).toBe('in-use')
  })
})
