import fs from 'node:fs'
import process from 'node:process'
import { type } from 'arktype'
import { describe, expect, it, vi } from 'vitest'
import { availableMemoryBytes, cpuTimesSnapshot, cpuUsedPercent, emptyHostView, isSwapCacheFresh, macAvailableBytes, memoryInfo, parseTemperature, pickCpuTemperature, readTemperature, sampleHost, swapPercentFromPageFile, swapPercentFromSysctl, temperatureFromCommand, usedPercent } from '#src/providers/host'
import { hostSchema } from '#src/shared/contracts'

function config(overrides: Record<string, unknown> = {}) {
  const parsed = hostSchema(overrides)
  if (parsed instanceof type.errors)
    throw new Error(parsed.summary)
  return parsed
}

describe('host sampling', () => {
  /** Off Linux, swap is a separate async read, so this synchronous call answers null there. */
  it('reports memory and swap as percentages, or as absent where the platform has no synchronous answer', () => {
    const { memoryUsedPercent, swapUsedPercent } = memoryInfo()
    expect(memoryUsedPercent).not.toBeNull()
    expect(memoryUsedPercent!).toBeGreaterThanOrEqual(0)
    expect(memoryUsedPercent!).toBeLessThanOrEqual(100)
    if (swapUsedPercent !== null) {
      expect(swapUsedPercent).toBeGreaterThanOrEqual(0)
      expect(swapUsedPercent).toBeLessThanOrEqual(100)
    }
    else {
      expect(process.platform, 'a null swap reading means this call has no synchronous source').not.toBe('linux')
    }
  })

  it('clamps a percentage the kernel can make nonsensical', () => {
    expect(usedPercent(1200, 1000)).toBe(0)
    expect(usedPercent(1000, 1000)).toBe(0)
    expect(usedPercent(400, 1000)).toBe(60)
    expect(usedPercent(-500, 1000)).toBe(100)
    expect(usedPercent(10, 0)).toBe(0)
    expect(usedPercent(0, 0)).toBe(0)
  })

  it('reports bounds a live sampling cannot violate', () => {
    const { memoryUsedPercent, swapUsedPercent } = memoryInfo()
    const readings = [['memory', memoryUsedPercent], ['swap', swapUsedPercent]] as const
    for (const [name, value] of readings) {
      if (value === null) {
        expect(name, 'only swap can be absent from this call').toBe('swap')
        continue
      }
      expect(Number.isFinite(value), `${name} must be finite`).toBe(true)
      expect(value, `${name} must not be negative`).toBeGreaterThanOrEqual(0)
      expect(value, `${name} must not exceed 100`).toBeLessThanOrEqual(100)
    }
  })

  /** Fed the real output shapes, since no Linux runner reaches these branches. */
  it('reads a macOS vm.swapusage line, clamped', () => {
    // The real shape: `total = 4096.00M  used = 1024.00M  free = 3072.00M  (encrypted)`.
    expect(swapPercentFromSysctl('total = 4096.00M  used = 1024.00M  free = 3072.00M')).toBe(25)
    expect(swapPercentFromSysctl('total = 4096.00M  used = 0.00M  free = 4096.00M')).toBe(0)
    expect(swapPercentFromSysctl('total = 4096.00M  used = 4096.00M  free = 0.00M')).toBe(100)

    expect(swapPercentFromSysctl('total = 4096.00M  used = 5120.00M')).toBe(100)
    expect(swapPercentFromSysctl('')).toBe(0)
    expect(swapPercentFromSysctl('vm.swapusage: bad')).toBe(0)
    expect(swapPercentFromSysctl('total = 0.00M  used = 0.00M')).toBe(0)
  })

  it('reads a Windows pagefile CSV row, clamped', () => {
    const header = '\uFEFF"AllocatedBaseSize","CurrentUsage"'
    expect(swapPercentFromPageFile(`${header}\n"4096","1024"`)).toBe(25)
    expect(swapPercentFromPageFile(`${header}\n"4096","0"`)).toBe(0)
    expect(swapPercentFromPageFile(`${header}\n"4096","4096"`)).toBe(100)

    expect(swapPercentFromPageFile(`${header}\n"4096","5120"`)).toBe(100)
    expect(swapPercentFromPageFile(header)).toBe(0)
    expect(swapPercentFromPageFile('')).toBe(0)
    expect(swapPercentFromPageFile(`${header}\n"0","0"`)).toBe(0)
  })

  it('measures a real filesystem', async () => {
    const sample = await sampleHost(config({ diskPaths: ['.'] }), target => target)

    expect(sample.cpus).toBeGreaterThan(0)
    expect(sample.loadAvg).toHaveLength(3)
    expect(sample.disks).toHaveLength(1)
    expect(sample.disks[0]!.totalBytes).toBeGreaterThan(0)
    expect(sample.disks[0]!.usedPercent).toBeGreaterThanOrEqual(0)
    expect(sample.sampledAt).not.toBeNull()
  })

  it('alerts when a threshold is crossed and stays quiet below it', async () => {
    const strict = await sampleHost(config({ diskPaths: ['.'], diskUsedPercent: 0.0001, memoryUsedPercent: 0.0001 }), t => t)
    expect(strict.alerts.some(alert => alert.includes('disk'))).toBe(true)
    expect(strict.alerts.some(alert => alert.includes('memory'))).toBe(true)

    // Every threshold is pinned above what any machine reports, so a loaded CI host cannot breach one.
    const relaxed = await sampleHost(config({
      diskPaths: ['.'],
      diskUsedPercent: 100,
      memoryUsedPercent: 100,
      loadPerCpu: 1e9,
      swapUsedPercent: 100,
    }), t => t)
    expect(relaxed.alerts).toEqual([])
  })

  // Windows has no load average (os.loadavg() is always zero), so nothing can cross a threshold.
  it.skipIf(process.platform === 'win32')('alerts on load per cpu', async () => {
    const onLoad = await sampleHost(config({ diskPaths: [], loadPerCpu: 0.0001, memoryUsedPercent: 100 }), t => t)
    expect(onLoad.alerts.some(alert => alert.includes('load'))).toBe(true)
  })

  it('skips disabled thresholds', async () => {
    const disabled = await sampleHost(config({ diskPaths: [], loadPerCpu: 0, memoryUsedPercent: 0, swapUsedPercent: 0, tempCelsius: 0 }), t => t)
    expect(disabled.alerts).toEqual([])
  })

  it('ignores paths that do not exist', async () => {
    const sample = await sampleHost(config({ diskPaths: ['/definitely/not/here'] }), t => t)
    expect(sample.disks).toEqual([])
  })

  it('offers an empty view before the first sample', () => {
    const view = emptyHostView(config({}))
    expect(view.sampledAt).toBeNull()
    expect(view.alerts).toEqual([])
    expect(view.loadAvg).toEqual([0, 0, 0])
  })

  it('carries the alert threshold the load band is measured against', async () => {
    expect(emptyHostView(config({ loadPerCpu: 4 })).loadAlertPerCpu).toBe(4)
    expect(emptyHostView(config({})).loadAlertPerCpu).toBe(2)

    const sample = await sampleHost(config({ diskPaths: [], loadPerCpu: 4 }), t => t)
    expect(sample.loadAlertPerCpu).toBe(4)
    const off = await sampleHost(config({ diskPaths: [], loadPerCpu: 0 }), t => t)
    expect(off.loadAlertPerCpu).toBe(0)
  })

  it('can be disabled', async () => {
    const view = emptyHostView(config({ enabled: false }))
    expect(view.enabled).toBe(false)
  })
})

/** Thresholds derive from what this machine reports, so a breach does not depend on runner load. */
describe('host alerts that need a real reading', () => {
  /** Filter to one alert kind: a busy CI runner also breaches the load threshold. */
  const swapAlerts = (alerts: string[]): string[] => alerts.filter(alert => alert.includes('swap'))
  const memoryAlerts = (alerts: string[]): string[] => alerts.filter(alert => alert.includes('memory'))

  it('alerts on swap when the threshold is below what the machine reports', async () => {
    const swapUsedPercent = memoryInfo().swapUsedPercent ?? 0
    // Half of whatever is actually used, so the comparison is satisfied by construction.
    const sample = await sampleHost(config({ diskPaths: [], swapUsedPercent: swapUsedPercent / 2, memoryUsedPercent: 100 }), t => t)

    if (swapUsedPercent === 0) {
      // No swap on this machine — macOS runners, typically — so nothing can breach it.
      expect(swapAlerts(sample.alerts), 'no swap to alert on').toEqual([])
      return
    }
    expect(swapAlerts(sample.alerts)).toHaveLength(1)
    expect(swapAlerts(sample.alerts)[0]).toMatch(/^swap is \d+\.\d% used$/)
  })

  it('alerts on memory when the threshold is below what the machine reports', async () => {
    const memoryUsedPercent = memoryInfo().memoryUsedPercent ?? 0
    const sample = await sampleHost(config({ diskPaths: [], memoryUsedPercent: memoryUsedPercent / 2, swapUsedPercent: 100 }), t => t)

    if (memoryUsedPercent === 0) {
      expect(memoryAlerts(sample.alerts)).toEqual([])
      return
    }
    expect(memoryAlerts(sample.alerts)).toHaveLength(1)
    expect(memoryAlerts(sample.alerts)[0]).toMatch(/^memory is \d+\.\d% used$/)
  })

  it('treats a zero threshold as disabled, for both', async () => {
    const sample = await sampleHost(config({ diskPaths: [], swapUsedPercent: 0, memoryUsedPercent: 0 }), t => t)
    expect(swapAlerts(sample.alerts)).toEqual([])
    expect(memoryAlerts(sample.alerts)).toEqual([])
    const strict = await sampleHost(config({ diskPaths: [], swapUsedPercent: 0, memoryUsedPercent: 0, loadPerCpu: 1e9 }), t => t)
    expect(swapAlerts(strict.alerts)).toEqual([])
  })
})

/** Real vm_stat text, since no Linux runner runs the macOS branch; Apple silicon pages are 16384 bytes. */
describe('macAvailableBytes', () => {
  const VM_STAT = [
    'Mach Virtual Memory Statistics: (page size of 16384 bytes)',
    'Pages free:                              100000.',
    'Pages active:                           1000000.',
    'Pages inactive:                          500000.',
    'Pages speculative:                        25000.',
    'Pages throttled:                              0.',
    'Pages wired down:                        200000.',
    'Pages purgeable:                          10000.',
    '"Translation faults":                  999999999.',
  ].join('\n')

  it('counts free, inactive, speculative and purgeable at the size vm_stat reports', () => {
    // 100000 + 500000 + 25000 + 10000 = 635000 pages of 16384 bytes.
    expect(macAvailableBytes(VM_STAT)).toBe(635_000 * 16384)
  })

  it('does not count active or wired pages as available', () => {
    const withHugeActive = VM_STAT.replace('Pages active:                           1000000.', 'Pages active:                          99999999.')
    expect(macAvailableBytes(withHugeActive)).toBe(635_000 * 16384)
  })

  /** Windows has no getconf, so the page size is NaN and there is no reading to assert. */
  it.skipIf(process.platform === 'win32')('falls back for a page size when the header is absent', () => {
    const headerless = VM_STAT.split('\n').slice(1).join('\n')
    expect(macAvailableBytes(headerless)).toBe(635_000 * getconfPageSize())
    expect(macAvailableBytes(headerless)).not.toBe(0)
  })

  it('refuses a reading it cannot take, rather than inventing a percentage', () => {
    expect(macAvailableBytes('')).toBeNull()
    expect(macAvailableBytes('Mach Virtual Memory Statistics: (page size of 4096 bytes)')).toBeNull()
  })

  it('reports "unknown" instead of 100% used when the reading fails', () => {
    expect(macAvailableBytes('nothing useful here')).toBeNull()
  })
})

function getconfPageSize(): number {
  // eslint-disable-next-line ts/no-require-imports
  const { execFileSync } = require('node:child_process') as typeof import('node:child_process')
  return Number.parseInt(execFileSync('getconf', ['PAGESIZE'], { encoding: 'utf8' }).trim(), 10)
}

/** On Linux /proc/meminfo answers first, so the platform fallback is reachable only through this seam. */
describe('availableMemoryBytes', () => {
  const VM_STAT = [
    'Mach Virtual Memory Statistics: (page size of 16384 bytes)',
    'Pages free:                              100000.',
    'Pages inactive:                          500000.',
    'Pages speculative:                        25000.',
    'Pages purgeable:                          10000.',
  ].join('\n')

  it('uses the OS reading on Linux and Windows', () => {
    expect(availableMemoryBytes('linux', 12_345)).toBe(12_345)
    expect(availableMemoryBytes('win32', 12_345)).toBe(12_345)
  })

  it('uses vm_stat on macOS, and never the free-page count', () => {
    const available = availableMemoryBytes('darwin', 100_000 * 16384, VM_STAT)
    expect(available).toBe(635_000 * 16384)
    expect(available, 'the macOS path took os.freemem()').not.toBe(100_000 * 16384)
  })

  it('reports unknown rather than falling back to a wrong number', () => {
    expect(availableMemoryBytes('darwin', 100_000 * 16384, '')).toBeNull()
  })
})

/** Tests the cache rule, not the read, because no Linux runner can perform the swap read. */
describe('isSwapCacheFresh', () => {
  it('reuses a reading inside the window, and refuses one outside it', () => {
    const cache = { at: 1000 }
    expect(isSwapCacheFresh(cache, 1000)).toBe(true)
    expect(isSwapCacheFresh(cache, 1000 + 59_999)).toBe(true)
    expect(isSwapCacheFresh(cache, 1000 + 60_000)).toBe(false)
    expect(isSwapCacheFresh(cache, 1000 + 60_001)).toBe(false)
  })

  it('never reuses an absent reading', () => {
    expect(isSwapCacheFresh(null, 5000)).toBe(false)
  })

  it('treats a clock that went backwards as stale, not as fresh', () => {
    expect(isSwapCacheFresh({ at: 10_000 }, 5_000)).toBe(false)
  })

  it('spawns at most once a minute at the default sampling interval', () => {
    let reads = 0
    let cache: { at: number } | null = null
    for (let t = 0; t < 3_600_000; t += 15_000) {
      if (!isSwapCacheFresh(cache, t)) {
        reads += 1
        cache = { at: t }
      }
    }
    expect(reads).toBe(60)
  })
})

describe('host cpu utilisation', () => {
  it('is the busy share of the whole machine, not of one core', () => {
    expect(cpuUsedPercent({ busyMs: 0, totalMs: 0 }, { busyMs: 4000, totalMs: 4000 })).toBe(100)
    expect(cpuUsedPercent({ busyMs: 0, totalMs: 0 }, { busyMs: 1000, totalMs: 4000 })).toBe(25)
    expect(cpuUsedPercent({ busyMs: 0, totalMs: 0 }, { busyMs: 0, totalMs: 4000 })).toBe(0)
  })

  it('never reports more than the machine has, however the counters add up', () => {
    expect(cpuUsedPercent({ busyMs: 100, totalMs: 100 }, { busyMs: 900, totalMs: 400 })).toBe(100)
  })

  it('is honest about a window it cannot measure', () => {
    expect(cpuUsedPercent({ busyMs: 5, totalMs: 5 }, { busyMs: 5, totalMs: 5 })).toBeNull()
    expect(cpuUsedPercent({ busyMs: 500, totalMs: 900 }, { busyMs: 100, totalMs: 950 })).toBeNull()
  })

  it('sums every core, so a busy machine reads busy', () => {
    const oneCore = (busy: number, idle: number) => ({
      times: { user: busy, nice: 0, sys: 0, idle, irq: 0 },
    })
    // Two cores: one fully busy, one fully idle.
    const snapshot = cpuTimesSnapshot([oneCore(1000, 0), oneCore(0, 1000)] as never)
    expect(snapshot.busyMs).toBe(1000)
    expect(snapshot.totalMs).toBe(2000)
    expect(cpuUsedPercent({ busyMs: 0, totalMs: 0 }, snapshot)).toBe(50)
  })

  it('reports null before a first sample, and a percentage after one', async () => {
    const first = await sampleHost(config({ diskPaths: [] }), t => t)
    const firstReading = first.cpuUsedPercent
    expect(firstReading === null || firstReading === undefined || (firstReading >= 0 && firstReading <= 100)).toBe(true)

    // os.cpus() times are whole milliseconds, so wait to give the second sample a window to divide by.
    await new Promise(resolve => setTimeout(resolve, 50))
    const second = await sampleHost(config({ diskPaths: [] }), t => t)
    const secondReading = second.cpuUsedPercent
    expect(secondReading).not.toBeUndefined()
    expect(secondReading).not.toBeNull()
    expect(secondReading!).toBeGreaterThanOrEqual(0)
    expect(secondReading!).toBeLessThanOrEqual(100)
  })

  it('offers no utilisation in the empty view', () => {
    expect(emptyHostView(config({})).cpuUsedPercent).toBeNull()
  })
})

describe('cpu temperature picks the cpu, not the hottest peripheral', () => {
  it('ignores a disk sitting beside the cpu', () => {
    expect(pickCpuTemperature([{ name: 'coretemp', celsius: 45 }, { name: 'nvme', celsius: 89 }])).toBe(45)
    expect(pickCpuTemperature([{ name: 'k10temp', celsius: 62 }, { name: 'amdgpu', celsius: 78 }])).toBe(62)
  })

  it('takes the hottest die when the cpu reports several', () => {
    expect(pickCpuTemperature([{ name: 'coretemp', celsius: 55 }, { name: 'coretemp', celsius: 71 }])).toBe(71)
    expect(pickCpuTemperature([{ name: 'x86_pkg_temp', celsius: 64 }, { name: 'acpitz', celsius: 40 }])).toBe(64)
  })

  it('falls back to the acpi zone when no chip names the cpu', () => {
    expect(pickCpuTemperature([{ name: 'acpitz', celsius: 48 }])).toBe(48)
  })

  it('answers null rather than a peripheral when nothing names the cpu', () => {
    expect(pickCpuTemperature([{ name: 'nvme', celsius: 89 }])).toBeNull()
    expect(pickCpuTemperature([])).toBeNull()
  })
})

describe('a configured temperature command', () => {
  it('parses the first plausible reading, wherever it sits in the output', () => {
    expect(parseTemperature('63.9')).toBe(63.9)
    expect(parseTemperature('Tctl: 64.5 C')).toBe(64.5)
    expect(parseTemperature('  \n  41 \n')).toBe(41)
  })

  it('refuses a value that is not a temperature', () => {
    expect(parseTemperature('garbage')).toBeNull()
    expect(parseTemperature('')).toBeNull()
    expect(parseTemperature('0')).toBeNull()
    expect(parseTemperature('999')).toBeNull()
    expect(parseTemperature('-5')).toBeNull()
  })

  it('runs a command line, including a pipeline', async () => {
    expect(await temperatureFromCommand('echo 63.9', 5000)).toBe(63.9)
    expect(await temperatureFromCommand('echo "Tctl: 64.5 C" | awk \'{print $2}\'', 5000)).toBe(64.5)
  })

  it('answers null for an empty command, a failure, or a hang', async () => {
    expect(await temperatureFromCommand('', 5000)).toBeNull()
    expect(await temperatureFromCommand('exit 3', 5000)).toBeNull()
    expect(await temperatureFromCommand('sleep 5; echo 50', 300)).toBeNull()
  })

  it('prefers the command over the built-in probe', async () => {
    expect(await readTemperature(config({ tempCommand: 'echo 77', tempCommandTimeoutMs: 5000 }))).toBe(77)
  })
})

describe('a disk path that never answers', () => {
  it('is not asked again while its first statfs is still stuck', async () => {
    const statfs = vi.spyOn(fs.promises, 'statfs').mockImplementation(() => new Promise(() => {}))
    try {
      const pending = sampleHost(config({ diskPaths: ['/mnt/hung-nfs'] }), t => t)
      // The first sample is parked on the hung mount; a second one must not queue behind it.
      const second = await sampleHost(config({ diskPaths: ['/mnt/hung-nfs'] }), t => t)
      expect(second.disks).toEqual([])
      expect(statfs).toHaveBeenCalledTimes(1)
      void pending
    }
    finally {
      statfs.mockRestore()
    }
  })
})

describe('a sample that never finishes', () => {
  it('gives up on a hung statfs, so the sample ends and the next one can run', async () => {
    const statfs = vi.spyOn(fs.promises, 'statfs').mockImplementation(() => new Promise(() => {}))
    try {
      const sample = await sampleHost(config({ diskPaths: ['/mnt/hung-smb'] }), t => t, 50)
      expect(sample.sampledAt, 'the sample must finish without the disk').not.toBeNull()
      expect(sample.disks).toEqual([])
      await sampleHost(config({ diskPaths: ['/mnt/hung-smb'] }), t => t, 50)
      expect(statfs).toHaveBeenCalledTimes(1)
    }
    finally {
      statfs.mockRestore()
    }
  })
})

describe('a reading the platform cannot take', () => {
  function asPlatform(platform: NodeJS.Platform): () => void {
    const original = Object.getOwnPropertyDescriptor(process, 'platform')!
    Object.defineProperty(process, 'platform', { ...original, value: platform })
    return () => Object.defineProperty(process, 'platform', original)
  }

  it('marks the Windows load average unmeasured instead of publishing an idle 0', async () => {
    const restore = asPlatform('win32')
    try {
      const sample = await sampleHost(config({ diskPaths: [] }), t => t)
      expect(sample.unmeasured).toContain('load')
      expect(sample.loadAvg, 'the wire value stays a number an older UI can format').toEqual([0, 0, 0])
    }
    finally {
      restore()
    }
  })

  /** The failing-read case lives in host-vmstat.test.ts: forcing the failure needs a node:child_process mock. */

  it('leaves the fallback memory reading absent when vm_stat failed', () => {
    expect(availableMemoryBytes('darwin', 1, '')).toBeNull()
  })
})
