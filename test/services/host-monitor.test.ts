import type { NotificationEvent } from '#src/services/notifications'
import { type } from 'arktype'
import { describe, expect, it, vi } from 'vitest'
import { HostMonitor } from '#src/services/host-monitor'
import { hostSchema } from '#src/shared/contracts'
import { hostReadings } from '#src/shared/host-readings'

function config(overrides: Record<string, unknown> = {}) {
  const parsed = hostSchema(overrides)
  if (parsed instanceof type.errors)
    throw new Error(parsed.summary)
  return parsed
}

function recorder(): { events: NotificationEvent[], notify: (event: NotificationEvent) => void } {
  const events: NotificationEvent[] = []
  return { events, notify: (event: NotificationEvent) => { events.push(event) } }
}

/** Thresholds no machine can cross, so the sample is quiet on any runner. */
const QUIET = {
  diskPaths: ['.'],
  diskUsedPercent: 100,
  memoryUsedPercent: 100,
  loadPerCpu: 1e9,
  swapUsedPercent: 100,
}

/** Thresholds crossed by anything, so the sample always alerts. */
const ALERTING = {
  diskPaths: ['.'],
  diskUsedPercent: 0.0001,
  memoryUsedPercent: 0.0001,
  loadPerCpu: 1e9,
  swapUsedPercent: 100,
}

describe('hostMonitor', () => {
  it('notifies once when a threshold is crossed, not once per sample', async () => {
    const sink = recorder()
    const monitor = new HostMonitor(() => config({ ...ALERTING, intervalMs: 5000 }), t => t, sink)

    await monitor.tick(10_000)
    expect(sink.events).toHaveLength(1)
    expect(sink.events[0]).toMatchObject({ serverId: 'host', reason: 'host' })
    expect(sink.events[0]!.detail.length).toBeGreaterThan(0)

    await monitor.tick(20_000)
    await monitor.tick(30_000)
    expect(sink.events).toHaveLength(1)
  })

  it('notifies recovery exactly once, and only after it was alerting', async () => {
    const sink = recorder()
    let thresholds: Record<string, unknown> = { ...ALERTING, intervalMs: 5000 }
    const monitor = new HostMonitor(() => config(thresholds), t => t, sink)

    await monitor.tick(10_000)
    expect(sink.events).toHaveLength(1)
    expect(monitor.view.alerts.length).toBeGreaterThan(0)

    thresholds = { ...QUIET, intervalMs: 5000 }
    await monitor.tick(20_000)
    expect(sink.events).toHaveLength(2)
    expect(sink.events[1]).toMatchObject({ reason: 'host-recovered' })
    expect(monitor.view.alerts).toEqual([])

    await monitor.tick(30_000)
    await monitor.tick(40_000)
    expect(sink.events).toHaveLength(2)
  })

  it('never reports a recovery it did not first report a breach for', async () => {
    const sink = recorder()
    const monitor = new HostMonitor(() => config({ ...QUIET, intervalMs: 5000 }), t => t, sink)

    await monitor.tick(10_000)
    await monitor.tick(20_000)
    expect(sink.events).toEqual([])
  })

  it('honours the sample interval, so a tick storm is not a sample storm', async () => {
    const sink = recorder()
    const monitor = new HostMonitor(() => config({ ...ALERTING, intervalMs: 60_000 }), t => t, sink)

    await monitor.tick(100_000)
    expect(sink.events).toHaveLength(1)

    // Object identity, not sampledAt: sampledAt is wall-clock while these ticks move simulated time.
    const firstSample = monitor.view
    expect(firstSample.sampledAt).not.toBeNull()

    await monitor.tick(110_000)
    await monitor.tick(120_000)
    expect(monitor.view, 'a tick inside the interval re-sampled').toBe(firstSample)

    await monitor.tick(200_000)
    expect(monitor.view, 'a tick past the interval did not re-sample').not.toBe(firstSample)
  })

  it('stops sampling when disabled, and says so in the view', async () => {
    const sink = recorder()
    let enabled = true
    const monitor = new HostMonitor(
      () => config({ ...ALERTING, intervalMs: 5000, enabled }),
      t => t,
      sink,
    )

    await monitor.tick(10_000)
    expect(sink.events).toHaveLength(1)

    enabled = false
    await monitor.tick(20_000)
    expect(monitor.view.enabled).toBe(false)
    const after = sink.events.length
    await monitor.tick(30_000)
    expect(sink.events).toHaveLength(after)
  })

  it('fans one breach out to every workspace that asked for host alerts', async () => {
    const first = recorder()
    const second = recorder()
    const monitor = new HostMonitor(() => config({ ...ALERTING, intervalMs: 5000 }), t => t, [first, second])

    await monitor.tick(10_000)
    expect(first.events).toHaveLength(1)
    expect(second.events).toHaveLength(1)
    expect(first.events[0]).toEqual(second.events[0])
  })

  it('accepts a single notifier as readily as a list', async () => {
    const only = recorder()
    const monitor = new HostMonitor(() => config({ ...ALERTING, intervalMs: 5000 }), t => t, only)

    await monitor.tick(10_000)
    expect(only.events).toHaveLength(1)
  })

  it('starts from an empty sample so a first frame is never a stale one', () => {
    const monitor = new HostMonitor(() => config({ ...QUIET }), t => t, recorder())
    expect(monitor.view.sampledAt).toBeNull()
    expect(monitor.view.alerts).toEqual([])
  })
})

describe('hostMonitor across alert kinds and switches', () => {
  it('notifies a new kind of breach while another is still standing', async () => {
    const sink = recorder()
    let thresholds: Record<string, unknown> = { ...QUIET, diskUsedPercent: 0.0001, intervalMs: 5000 }
    const monitor = new HostMonitor(() => config(thresholds), t => t, sink)

    await monitor.tick(10_000)
    expect(sink.events).toHaveLength(1)

    thresholds = { ...thresholds, memoryUsedPercent: 0.0001 }
    await monitor.tick(20_000)
    expect(sink.events).toHaveLength(2)
    expect(sink.events[1]).toMatchObject({ reason: 'host' })
    expect(sink.events[1]!.detail).toContain('memory')

    thresholds = { ...thresholds, memoryUsedPercent: 100 }
    await monitor.tick(30_000)
    expect(sink.events).toHaveLength(2)
  })

  it('closes a standing alert when sampling is switched off', async () => {
    const sink = recorder()
    let enabled = true
    const monitor = new HostMonitor(() => config({ ...ALERTING, intervalMs: 5000, enabled }), t => t, sink)
    await monitor.tick(10_000)
    expect(sink.events).toHaveLength(1)

    enabled = false
    await monitor.tick(20_000)
    expect(sink.events).toHaveLength(2)
    expect(sink.events[1]).toMatchObject({ reason: 'host-recovered' })
    expect(monitor.view.enabled).toBe(false)
    expect(hostReadings(monitor.view).sampled).toBe(false)
  })

  it('publishes no readings once the last sample is several intervals old', async () => {
    const monitor = new HostMonitor(() => config({ ...QUIET, intervalMs: 5000 }), t => t, recorder())
    await monitor.tick(10_000)
    const sampledAt = monitor.view.sampledAt!
    expect(sampledAt).not.toBeNull()

    const now = vi.spyOn(Date, 'now').mockReturnValue(sampledAt + 60_000)
    try {
      expect(monitor.view.sampledAt, 'a stale sample is not the machine').toBeNull()
    }
    finally {
      now.mockRestore()
    }
    expect(monitor.view.sampledAt).toBe(sampledAt)
  })
})
