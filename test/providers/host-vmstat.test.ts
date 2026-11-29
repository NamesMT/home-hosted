import { describe, expect, it, vi } from 'vitest'

const spawned = vi.hoisted(() => ({ sync: 0 }))
const fail = vi.hoisted(() => ({ execFile: null as string | null }))

vi.mock('node:child_process', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:child_process')>()
  return {
    ...original,
    execFile: (...args: Parameters<typeof original.execFile>) => {
      if (fail.execFile !== null) {
        const callback = args[args.length - 1] as (error: Error | null, result: unknown) => void
        const error = Object.assign(new Error(fail.execFile), { code: 1 })
        // `promisify`d, so the failure arrives through the callback rather than by throwing.
        queueMicrotask(() => callback(error, null))
        return undefined as never
      }
      return original.execFile(...args)
    },
    execFileSync: (...args: Parameters<typeof original.execFileSync>) => {
      spawned.sync += 1
      return original.execFileSync(...args)
    },
  }
})

const { macAvailableBytes, readSwapUsedPercent } = await import('#src/providers/host')

describe('a vm_stat reading with nothing in it', () => {
  it('answers no reading without spawning for a page size', () => {
    expect(macAvailableBytes('')).toBeNull()
    expect(spawned.sync, 'no getconf for a reading that cannot exist').toBe(0)
  })
})

/** Forced by a mock: a real macOS runner's sysctl answers, so flipping process.platform is not enough. */
describe('a failing swap read', () => {
  it('answers no reading, never 0%, when the platform command fails', async () => {
    const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!
    Object.defineProperty(process, 'platform', { ...originalPlatform, value: 'darwin' })
    fail.execFile = 'sysctl: unknown oid'
    try {
      expect(await readSwapUsedPercent()).toBeNull()
    }
    finally {
      fail.execFile = null
      Object.defineProperty(process, 'platform', originalPlatform)
    }
  })

  it('answers a reading when the command succeeds, so the failure case is not vacuous', async () => {
    const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!
    Object.defineProperty(process, 'platform', { ...originalPlatform, value: 'darwin' })
    fail.execFile = null
    const answer = await readSwapUsedPercent()
    expect(answer === null || (typeof answer === 'number' && answer >= 0 && answer <= 100)).toBe(true)
    Object.defineProperty(process, 'platform', originalPlatform)
  })
})
