import type { ControlView } from '@shared/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { followMove, moveKept, moveTarget } from '../followMove'

const HERE = 'http://127.0.0.1:3999'
const replace = vi.fn()
/** Which origins answer; read at each attempt. */
let up: Set<string>

function page(origin: string): void {
  const location = { origin, protocol: new URL(origin).protocol, pathname: '/global/settings', search: '?section=tls', hash: '', replace }
  vi.stubGlobal('location', location)
  vi.stubGlobal('window', { location })
}

beforeEach(() => {
  vi.useFakeTimers()
  replace.mockReset()
  up = new Set()
  page(HERE)
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (!up.has(new URL(url).origin))
      throw new TypeError('Failed to fetch')
    return new Response('{}')
  }))
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

async function outcome(target: string, during?: () => void) {
  const result = followMove(target)
  await vi.advanceTimersByTimeAsync(1_000)
  during?.()
  await vi.advanceTimersByTimeAsync(20_000)
  return await result
}

describe('moveTarget', () => {
  it('is null when nothing moves, and an origin when it does', () => {
    const control = { url: HERE }
    expect(moveTarget({ rebinding: false, targetUrl: HERE, control })).toBeNull()
    expect(moveTarget({ rebinding: true, targetUrl: null, control })).toBe(HERE)
    expect(moveTarget({ rebinding: true, targetUrl: 'http://localhost:80', control })).toBe('http://localhost')
  })
})

describe('moveKept', () => {
  it('notices each listener setting that went back', () => {
    const now = { host: 'local', port: 3999, tls: { enabled: false }, auth: { trustProxy: false } } as unknown as ControlView
    expect(moveKept(undefined, now)).toBe(true)
    expect(moveKept({ host: 'local', port: 3999 }, now)).toBe(true)
    for (const asked of [{ host: 'lan' }, { port: 4000 }, { tls: { enabled: true } }, { auth: { trustProxy: true } }] as const)
      expect(moveKept(asked, now), JSON.stringify(asked)).toBe(false)
  })
})

describe('followMove', () => {
  it('reconnects in place when the address stays', async () => {
    expect(await outcome(HERE, () => up.add(HERE))).toBe('reconnected')
    expect(replace).not.toHaveBeenCalled()
  })

  it('takes the same page to a new address once it answers', async () => {
    up.add(HERE)
    expect(await outcome('http://127.0.0.1:4000', () => up.add('http://127.0.0.1:4000'))).toBe('leaving')
    expect(replace).toHaveBeenCalledWith('http://127.0.0.1:4000/global/settings?section=tls')
  })

  it('goes to https the browser cannot check, but only once the old address is gone', async () => {
    up.add(HERE)
    const result = followMove('https://127.0.0.1:3999')
    await vi.advanceTimersByTimeAsync(3_000)
    expect(replace).not.toHaveBeenCalled()
    up.clear()
    await vi.advanceTimersByTimeAsync(3_000)
    expect(await result).toBe('leaving')
    expect(replace).toHaveBeenCalledWith('https://127.0.0.1:3999/global/settings?section=tls')
  })

  it('stays, and says so, when the panel never moved', async () => {
    up.add(HERE)
    expect(await outcome('https://127.0.0.1:3999')).toBe('failed')
    expect(await outcome('http://127.0.0.1:4000')).toBe('failed')
    expect(replace).not.toHaveBeenCalled()
  })
})
