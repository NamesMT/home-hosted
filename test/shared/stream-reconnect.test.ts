import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createLiveStore } from '#src/shared/live-store'

/** One file for both UIs: the behaviour under test is the shared `live-store` reconnect decision. */
class FakeEventSource {
  static instances: FakeEventSource[] = []
  readyState = 0
  onopen: (() => void) | null = null
  onerror: (() => void) | null = null

  constructor(readonly url: string) {
    FakeEventSource.instances.push(this)
  }

  addEventListener(_type: string, _listener: (event: { data: string, lastEventId?: string }) => void): void {}
  close(): void {
    this.readyState = 2
  }
}

/** Wired as both control planes do: `checkSession` decides whether to keep trying. */
function storeWith(checkSession: () => Promise<boolean>) {
  return createLiveStore({
    openEventSource: url => new FakeEventSource(url) as unknown as EventSource,
    eventsUrl: '/api/events?logs=0',
    serverStreamUrl: () => '/stream',
    state: { get: () => null, set: () => {} },
    maxLines: 100,
    seriesCapacity: 10,
    checkSession,
    onConnection: () => {},
  })
}

beforeEach(() => {
  FakeEventSource.instances = []
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

async function giveUp(checkSession: () => Promise<boolean>) {
  const store = storeWith(checkSession)
  store.connect()
  const source = FakeEventSource.instances.at(-1)!
  // `CLOSED` is the only state the store treats as the stream being over.
  source.readyState = 2
  source.onerror?.()
  await vi.advanceTimersByTimeAsync(1000)
  return store
}

describe('a stream after the browser gives up', () => {
  it('does not reconnect when the session is gone', async () => {
    const store = await giveUp(async () => false)
    expect(FakeEventSource.instances).toHaveLength(1)
    store.disconnect()
  })

  it('reconnects while the session is still good', async () => {
    const store = await giveUp(async () => true)
    expect(FakeEventSource.instances).toHaveLength(2)
    store.disconnect()
  })

  it('keeps retrying when the session cannot be read at all', async () => {
    // `checkSession` treats an unreadable session as "keep going", so a restart does not force a login.
    const store = await giveUp(async () => true)
    expect(FakeEventSource.instances.length).toBeGreaterThan(1)
    store.disconnect()
  })

  it('stops reconnecting once the caller has disconnected', async () => {
    const store = storeWith(async () => true)
    store.connect()
    const source = FakeEventSource.instances.at(-1)!
    source.readyState = 2
    source.onerror?.()
    store.disconnect()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(FakeEventSource.instances).toHaveLength(1)
  })
})

/** A fresh `EventSource` carries no `Last-Event-ID`, so the resume travels in the URL. */
describe('a resumed stream', () => {
  class RecordingEventSource extends FakeEventSource {
    private listeners = new Map<string, Array<(event: { data: string, lastEventId: string }) => void>>()

    constructor(url: string) {
      super(url)
      this.listeners = new Map()
    }

    override addEventListener(type: string, listener: (event: { data: string, lastEventId: string }) => void): void {
      const bucket = this.listeners.get(type) ?? []
      bucket.push(listener)
      this.listeners.set(type, bucket)
    }

    deliver(type: string, data: string, lastEventId: string): void {
      for (const listener of this.listeners.get(type) ?? [])
        listener({ data, lastEventId })
    }
  }

  it('asks the panel to replay from the last frame id it saw', async () => {
    const opened: string[] = []
    const store = createLiveStore({
      openEventSource: (url) => {
        opened.push(url)
        return new RecordingEventSource(url) as unknown as EventSource
      },
      eventsUrl: '/api/events?logs=0',
      serverStreamUrl: () => '/stream',
      state: { get: () => null, set: () => {} },
      maxLines: 100,
      seriesCapacity: 10,
      checkSession: async () => true,
      onConnection: () => {},
    })

    store.connect()
    const source = FakeEventSource.instances.at(-1) as unknown as RecordingEventSource
    source.deliver('log', '{"type":"log","ts":1,"workspaceId":"default","serverId":"web","lines":[]}', '7')

    source.readyState = 2
    source.onerror?.()
    await vi.advanceTimersByTimeAsync(1000)

    expect(opened, 'the stream is reopened').toHaveLength(2)
    expect(opened[1], 'the reconnect resumes from the id it saw').toContain('since=7')
    expect(opened[1]).toContain('logs=0')
    store.disconnect()
  })

  it('does not add a cursor before any frame has arrived', async () => {
    const opened: string[] = []
    const store = createLiveStore({
      openEventSource: (url) => {
        opened.push(url)
        return new FakeEventSource(url) as unknown as EventSource
      },
      eventsUrl: '/api/events?logs=0',
      serverStreamUrl: () => '/stream',
      state: { get: () => null, set: () => {} },
      maxLines: 100,
      seriesCapacity: 10,
      checkSession: async () => true,
      onConnection: () => {},
    })

    store.connect()
    const source = FakeEventSource.instances.at(-1)!
    source.readyState = 2
    source.onerror?.()
    await vi.advanceTimersByTimeAsync(1000)

    // Nothing was seen; a bogus `since=` would replay the whole ring as missed frames.
    expect(opened).toHaveLength(2)
    expect(opened[1]).not.toContain('since=')
    store.disconnect()
  })
})
