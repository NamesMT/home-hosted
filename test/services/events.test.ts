import type { AppState } from '#src/shared/contracts'
import { describe, expect, it, vi } from 'vitest'
import { EventHub } from '#src/services/events'

function logMessage(workspaceId: string, serverId: string): Parameters<EventHub['publish']>[0] {
  return { type: 'log', ts: 1, workspaceId, serverId, lines: [{ ts: 1, stream: 'stdout', text: 'x' }] }
}

describe('event hub', () => {
  it('does not keep logs hot for state-only or other-workspace subscriptions, including resumes', () => {
    const hub = new EventHub()
    const off = hub.subscribe(null, vi.fn(), [])
    expect(hub.hasStateListeners).toBe(true)
    expect(hub.hasLogListeners('alpha', 'web')).toBe(false)
    const limited = hub.subscribeFrom(null, 0, vi.fn(), ['beta'])
    expect(hub.hasLogListeners('alpha', 'web')).toBe(false)
    expect(hub.hasLogListeners('beta', 'web')).toBe(true)
    off()
    limited()
    expect(hub.hasStateListeners).toBe(false)
    expect(hub.hasLogListeners('beta', 'web')).toBe(false)
  })

  it('counts only listeners that can receive the frame', () => {
    const hub = new EventHub()
    const off = hub.subscribe('alpha/web', vi.fn())
    expect(hub.hasStateListeners).toBe(false)
    expect(hub.hasLogListeners('alpha', 'web')).toBe(true)
    expect(hub.hasLogListeners('beta', 'web')).toBe(false)
    const all = hub.subscribe(null, vi.fn())
    expect(hub.hasStateListeners).toBe(true)
    expect(hub.hasLogListeners('beta', 'web')).toBe(true)
    all()
    off()
    expect(hub.hasLogListeners('alpha', 'web')).toBe(false)
  })

  it('delivers a server-scoped message only to that workspace’s subscriber', () => {
    const hub = new EventHub()
    const alpha = vi.fn()
    const beta = vi.fn()
    hub.subscribe('alpha/web', alpha)
    hub.subscribe('beta/web', beta)

    hub.publish(logMessage('alpha', 'web'))

    expect(alpha, 'the addressed subscriber').toHaveBeenCalledTimes(1)
    expect(beta, 'the same-named server in another workspace').not.toHaveBeenCalled()
  })

  it('delivers to every unscoped subscriber as well', () => {
    const hub = new EventHub()
    const all = vi.fn()
    hub.subscribe(null, all)
    hub.publish(logMessage('alpha', 'web'))
    hub.publish({ type: 'state', ts: 1, state: {} as AppState })
    expect(all).toHaveBeenCalledTimes(2)
  })

  it('drops a listener that throws, and keeps the others', () => {
    const hub = new EventHub()
    const bad = vi.fn(() => { throw new Error('this subscriber is broken') })
    const good = vi.fn()
    hub.subscribe(null, bad)
    hub.subscribe(null, good)

    expect(() => hub.publish({ type: 'state', ts: 1, state: {} as AppState })).not.toThrow()
    expect(good, 'one broken subscriber must not stop the rest').toHaveBeenCalledTimes(1)

    hub.publish({ type: 'state', ts: 2, state: {} as AppState })
    expect(bad, 'a throwing listener is dropped, not retried').toHaveBeenCalledTimes(1)
    expect(good).toHaveBeenCalledTimes(2)
  })

  it('stops delivering after unsubscribe, and tolerates unsubscribing twice', () => {
    const hub = new EventHub()
    const listener = vi.fn()
    const off = hub.subscribe('alpha/web', listener)
    hub.publish(logMessage('alpha', 'web'))
    expect(listener).toHaveBeenCalledTimes(1)

    off()
    off()
    hub.publish(logMessage('alpha', 'web'))
    expect(listener, 'unsubscribed').toHaveBeenCalledTimes(1)
  })

  it('unsubscribes a listener from inside its own callback without skipping the next one', () => {
    const hub = new EventHub()
    const second = vi.fn()
    let off: () => void = () => {}
    const first = vi.fn(() => { off() })
    off = hub.subscribe(null, first)
    hub.subscribe(null, second)

    hub.publish({ type: 'state', ts: 1, state: {} as AppState })
    expect(first).toHaveBeenCalledTimes(1)
    expect(second, 'self-unsubscribe must not skip the following listener').toHaveBeenCalledTimes(1)
  })
})

describe('event hub resume buffer', () => {
  function logFrame(workspaceId: string, serverId: string, text: string) {
    return { type: 'log' as const, ts: 1, workspaceId, serverId, lines: [{ ts: 1, stream: 'stdout' as const, text }] }
  }

  it('numbers every published frame monotonically from one counter', () => {
    const hub = new EventHub()
    const seen: number[] = []
    hub.subscribe(null, (_message, seq) => seen.push(seq))
    for (let index = 0; index < 5; index++)
      hub.publish(logFrame('alpha', 'web', `line-${index}`))

    expect(seen).toEqual([1, 2, 3, 4, 5])
    expect(hub.lastSeq).toBe(5)
  })

  it('replays only the log frames published after the given sequence', () => {
    const hub = new EventHub()
    hub.publish(logFrame('alpha', 'web', 'a'))
    hub.publish(logFrame('alpha', 'web', 'b'))
    const resumed: string[] = []
    hub.subscribeFrom(null, 1, (message) => {
      if (message.type === 'log')
        resumed.push(message.lines[0]!.text)
    })

    expect(resumed).toEqual(['b'])
    hub.publish(logFrame('alpha', 'web', 'c'))
    expect(resumed).toEqual(['b', 'c'])
  })

  it('never buffers a snapshot, only log frames', () => {
    const hub = new EventHub()
    hub.publish({ type: 'state', ts: 1, state: {} as AppState })
    hub.publish({ type: 'server', ts: 1, workspaceId: 'alpha', serverId: 'web', server: {} as never })
    hub.publish(logFrame('alpha', 'web', 'only-me'))

    expect(hub.bufferedFrames).toBe(1)
    const resumed: string[] = []
    hub.subscribeFrom(null, 0, message => resumed.push(message.type))
    expect(resumed).toEqual(['log'])
  })

  it('keeps the buffer bounded by frame count, dropping the oldest', () => {
    const hub = new EventHub()
    for (let index = 0; index < 300; index++)
      hub.publish(logFrame('alpha', 'web', `line-${index}`))

    expect(hub.bufferedFrames).toBeLessThanOrEqual(200)
    const replayed: string[] = []
    hub.subscribeFrom(null, -1, (message) => {
      if (message.type === 'log')
        replayed.push(message.lines[0]!.text)
    })
    expect(replayed).toHaveLength(hub.bufferedFrames)
    expect(replayed.at(-1)).toBe('line-299')
    expect(replayed[0]).toBe(`line-${299 - hub.bufferedFrames + 1}`)
  })

  it('makes an evicted gap visible from the sequence jump', () => {
    const hub = new EventHub()
    for (let index = 0; index < 300; index++)
      hub.publish(logFrame('alpha', 'web', `line-${index}`))

    const since = 1
    const replayed: number[] = []
    hub.subscribeFrom(null, since, (_message, seq) => replayed.push(seq))

    expect(replayed.length, 'the retained tail is what a resume replays').toBe(hub.bufferedFrames)
    const first = replayed[0]!
    expect(first, 'a resume past the buffer must not replay from the requested point').toBeGreaterThan(since + 1)
    expect(replayed.at(-1)).toBe(300)
  })

  it('keeps the buffer bounded by bytes, not only by frame count', () => {
    const hub = new EventHub()
    for (let index = 0; index < 200; index++)
      hub.publish(logFrame('alpha', 'web', 'x'.repeat(8192)))

    expect(hub.bufferedFrames, 'a byte ceiling must bind before the frame ceiling').toBeLessThan(200)
  })

  it('replays a scoped subscriber only its own server’s frames', () => {
    const hub = new EventHub()
    hub.publish(logFrame('alpha', 'web', 'mine'))
    hub.publish(logFrame('beta', 'web', 'someone else'))
    hub.publish(logFrame('alpha', 'api', 'also not mine'))

    const replayed: string[] = []
    hub.subscribeFrom('alpha/web', 0, (message) => {
      if (message.type === 'log')
        replayed.push(message.lines[0]!.text)
    })
    expect(replayed).toEqual(['mine'])
  })
})
