// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick, ref } from 'vue'

/** A tail request has no token, so the last answer wins; a deferred `fetchLogHistory` drives the ordering. */
const pending: Array<{ id: string, query?: Record<string, unknown>, resolve: (value: unknown) => void }> = []
const selectedId = ref<string | null>('alpha')

vi.mock('@/lib/api', () => ({
  fetchLogHistory: (id: string, query: Record<string, unknown>) => new Promise((resolve) => { pending.push({ id, query, resolve }) }),
  listLogServers: async () => [{ serverId: 'alpha' }, { serverId: 'beta' }],
  clearLogs: async () => ({}),
}))
vi.mock('@/composables/useControlPlane', () => ({ resetLogs: () => {}, unwatchLogs: () => {}, watchLogs: () => {} }))
vi.mock('@/composables/useUi', () => ({ selectedId, flash: () => {}, useUi: () => ({ selectedId }) }))
// Keep the module's own exports and stub only the two that register against the real shell:
// a hand-written mock loses every new export.
vi.mock('@/composables/useKeymap', async importOriginal => ({
  ...(await importOriginal<typeof import('../src/composables/useKeymap')>()),
  useKeyHandler: () => {},
  useKeyHints: () => {},
}))
vi.mock('@/composables/useWorkspaces', () => ({
  useWorkspaces: () => ({
    activeId: ref('default'),
    workspaces: ref([]),
    selected: ref({ id: 'default', servers: [] }),
    serversOf: () => [],
  }),
}))

const history = (text: string) => ({ lines: [{ ts: 1, stream: 'stdout', text }], searched: 1, total: 1 })

beforeEach(() => {
  pending.length = 0
  selectedId.value = 'alpha'
})

afterEach(() => {
  vi.clearAllMocks()
})

describe('logTail responses', () => {
  it('ignores a slower answer for the server the person already left', async () => {
    const LogsView = (await import('@/views/LogsView.vue')).default
    const wrapper = mount(LogsView)
    await flushPromises()
    await nextTick()

    selectedId.value = 'beta'
    await flushPromises()
    await nextTick()

    const alpha = pending.find(entry => entry.id === 'alpha')
    const beta = pending.find(entry => entry.id === 'beta')
    expect(alpha, 'alpha request never started').toBeDefined()
    expect(beta, 'beta request never started').toBeDefined()

    // Beta answers first, then alpha's stale answer arrives.
    beta!.resolve(history('beta-line'))
    await flushPromises()
    await nextTick()
    alpha!.resolve(history('alpha-line'))
    await flushPromises()
    await nextTick()

    expect(wrapper.text()).toContain('beta-line')
    expect(wrapper.text()).not.toContain('alpha-line')

    wrapper.unmount()
  })
})

/** The stream select and the debounced search decide which lines the server is asked for. */
describe('disk-mode filters', () => {
  it('asks for the stream the person picked, and omits it for "all streams"', async () => {
    const LogsView = (await import('@/views/LogsView.vue')).default
    const wrapper = mount(LogsView)
    await flushPromises()
    await nextTick()

    const select = wrapper.findAll('select').find(node => node.attributes('title') === 'stream')
    expect(select, 'no stream select').toBeDefined()

    await select!.setValue('stderr')
    await flushPromises()
    await nextTick()
    expect(pending.at(-1)?.query?.stream, 'picking stderr must send stream=stderr').toBe('stderr')

    await select!.setValue('')
    await flushPromises()
    await nextTick()
    expect(pending.at(-1)?.query?.stream, '"all streams" must omit the parameter').toBeUndefined()

    wrapper.unmount()
  })

  it('debounces the search box instead of firing per keystroke', async () => {
    vi.useFakeTimers()
    try {
      const LogsView = (await import('@/views/LogsView.vue')).default
      const wrapper = mount(LogsView)
      await vi.advanceTimersByTimeAsync(0)
      const before = pending.length

      const input = wrapper.find('input[type="search"]')
      expect(input.exists(), 'no search input').toBe(true)
      for (const value of ['a', 'ab', 'abc', 'abcd', 'abcde'])
        await input.setValue(value)

      expect(pending.length, 'a search fired per keystroke').toBe(before)

      await vi.advanceTimersByTimeAsync(400)
      expect(pending.length).toBe(before + 1)
      expect(pending.at(-1)?.query?.search).toBe('abcde')

      wrapper.unmount()
    }
    finally {
      vi.useRealTimers()
    }
  })
})
