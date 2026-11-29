import type { LogLine } from '@shared/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, effectScope, nextTick, ref } from 'vue'
import { useServerLogs } from '../src/composables/useControlPlane'

interface Listener {
  (event: { data: string }): void
}

class FakeEventSource {
  static instances: FakeEventSource[] = []
  readonly url: string
  onerror: (() => void) | null = null
  closed = false
  private readonly listeners = new Map<string, Listener[]>()

  constructor(url: string) {
    this.url = url
    FakeEventSource.instances.push(this)
  }

  addEventListener(type: string, listener: Listener): void {
    const existing = this.listeners.get(type) ?? []
    existing.push(listener)
    this.listeners.set(type, existing)
  }

  close(): void {
    this.closed = true
  }

  emit(type: string, payload: unknown): void {
    for (const listener of this.listeners.get(type) ?? [])
      listener({ data: JSON.stringify(payload) })
  }
}

function line(text: string, ts = 1): LogLine {
  return { ts, stream: 'stdout', text }
}

function logFrame(lines: LogLine[], serverId = 'demo') {
  return { type: 'log', ts: Date.now(), serverId, lines }
}

function latest(): FakeEventSource {
  const source = FakeEventSource.instances.at(-1)
  if (!source)
    throw new Error('no stream was opened')
  return source
}

beforeEach(() => {
  FakeEventSource.instances = []
  vi.stubGlobal('EventSource', FakeEventSource)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('useServerLogs', () => {
  it('opens a stream once the server id is known, and closes it when it goes away', async () => {
    const id = ref<string | null>(null)
    const scope = effectScope()
    scope.run(() => useServerLogs(() => 'default', id))

    expect(FakeEventSource.instances).toHaveLength(0)

    id.value = 'demo'
    await nextTick()
    expect(FakeEventSource.instances).toHaveLength(1)
    expect(latest().url).toBe('/api/servers/demo/stream?workspace=default')

    id.value = null
    await nextTick()
    expect(latest().closed).toBe(true)

    scope.stop()
  })

  it('opens nothing until a workspace is selected too', async () => {
    const workspace = ref<string | null>(null)
    const scope = effectScope()
    scope.run(() => useServerLogs(workspace, () => 'demo'))

    expect(FakeEventSource.instances).toHaveLength(0)

    workspace.value = 'work'
    await nextTick()
    expect(latest().url).toBe('/api/servers/demo/stream?workspace=work')

    scope.stop()
  })

  it('invalidates on the first batch, so a cached view shows it without a remount', async () => {
    const id = ref<string | null>(null)
    const scope = effectScope()
    const logs = scope.run(() => useServerLogs(() => 'default', id))!

    const liveLines = computed(() => {
      void logs.version.value
      return logs.lines()
    })
    expect(liveLines.value).toEqual([])

    id.value = 'alpha'
    await nextTick()
    latest().emit('log', logFrame([line('first'), line('second')], 'alpha'))

    expect(texts(liveLines.value)).toEqual(['first', 'second'])
    expect(logs.count.value).toBe(2)

    latest().emit('log', logFrame([line('third', 2)], 'alpha'))
    expect(texts(liveLines.value)).toEqual(['first', 'second', 'third'])

    scope.stop()
  })

  it('hands out a new array per batch, so a derived count cannot go stale', async () => {
    // Vue skips a computed's subscribers when the new value is Object.is-equal, so each batch needs
    // a new array identity, and the version makes views re-read.
    const scope = effectScope()
    const logs = scope.run(() => useServerLogs(() => 'default', () => 'gamma'))!
    await nextTick()

    const first = logs.lines()
    latest().emit('log', logFrame([line('a'), line('b')], 'gamma'))

    expect(logs.lines()).not.toBe(first)
    expect(texts(logs.lines())).toEqual(['a', 'b'])

    const total = computed(() => {
      void logs.version.value
      return logs.lines().length
    })
    expect(total.value).toBe(2)

    const second = logs.lines()
    latest().emit('log', logFrame([line('c', 3)], 'gamma'))
    expect(logs.lines()).not.toBe(second)
    expect(total.value).toBe(3)

    scope.stop()
  })

  it('bumps the same signal when the buffer is cleared', async () => {
    const scope = effectScope()
    const logs = scope.run(() => useServerLogs(() => 'default', () => 'beta'))!
    await nextTick()

    latest().emit('log', logFrame([line('something')], 'beta'))
    expect(logs.lines()).toHaveLength(1)

    const before = logs.version.value
    logs.clear()
    expect(logs.version.value).toBeGreaterThan(before)
    expect(logs.lines()).toEqual([])
    expect(logs.count.value).toBe(0)

    scope.stop()
  })

  it('does not replay a previous connection\'s tail into a fresh stream', async () => {
    const scope = effectScope()
    const id = ref<string | null>('beta')
    const logs = scope.run(() => useServerLogs(() => 'default', id))!
    await nextTick()

    const tail = [line('a'), line('b')]
    latest().emit('log', logFrame(tail, 'beta'))
    expect(texts(logs.lines())).toEqual(['a', 'b'])

    id.value = null
    await nextTick()
    id.value = 'beta'
    await nextTick()

    const second = latest()
    expect(second).not.toBe(FakeEventSource.instances[0])
    second.emit('log', logFrame(tail, 'beta'))

    expect(texts(logs.lines())).toEqual(['a', 'b'])
    expect(logs.count.value).toBe(2)

    scope.stop()
  })
})

function texts(lines: LogLine[]): string[] {
  return lines.map(entry => entry.text)
}

describe('sharing one stream between two viewers', () => {
  it('closes only when the last viewer leaves', async () => {
    const workspace = ref<string | null>('default')
    const server = ref<string | null>('shared')

    const first = effectScope()
    const second = effectScope()
    first.run(() => useServerLogs(workspace, server))
    second.run(() => useServerLogs(workspace, server))
    await nextTick()

    expect(FakeEventSource.instances).toHaveLength(1)
    const source = latest()

    first.stop()
    await nextTick()
    expect(source.closed).toBe(false)

    second.stop()
    await nextTick()
    expect(source.closed).toBe(true)
  })
})
