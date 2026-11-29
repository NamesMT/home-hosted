// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'

/** "All streams" must send the parameter absent: the server reads an empty string as matching nothing. */
const pending: Array<{ query?: Record<string, unknown> }> = []

vi.mock('@/lib/api', async (importOriginal) => {
  // Spread the real module: a plain object has no module namespace, which Vue's ref-unwrapping rejects.
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return {
    ...actual,
    fetchLogHistory: (_id: string, query: Record<string, unknown>) => {
      pending.push({ query })
      return Promise.resolve({ lines: [{ ts: 1, stream: 'stderr', text: 'boom' }], searched: null })
    },
    fetchLogServers: async () => [{
      serverId: 'web',
      label: 'web',
      status: 'running',
      enabled: true,
      sizeBytes: 10,
      files: [],
    }],
    clearLogs: async () => ({}),
  }
})
vi.mock('@/composables/useControlPlane', () => ({
  useServerLogs: () => ({ lines: () => [], version: ref(0) }),
  resetLogs: () => {},
  unwatchLogs: () => {},
  watchLogs: () => {},
}))
vi.mock('@/composables/useWorkspaces', () => ({
  useWorkspaces: () => ({
    activeId: ref('default'),
    workspaces: ref([{ id: 'default', label: 'Default' }]),
    selected: ref({ id: 'default', label: 'Default', servers: [] }),
  }),
}))
vi.mock('@/composables/useUi', () => ({ useUi: () => ({}), selectedId: ref(null), flash: () => {} }))
vi.mock('@/composables/useKeymap', () => ({ useKeyHandler: () => {} }))
vi.mock('vue-router', () => ({
  useRoute: () => ({ query: {} }),
  useRouter: () => ({ push: () => {} }),
  RouterLink: { template: '<a><slot /></a>' },
}))

beforeEach(() => {
  pending.length = 0
})

describe('logs stream filter', () => {
  it('asks for the chosen stream and omits it for all streams', async () => {
    const LogsView = (await import('@/views/LogsView.vue')).default
    const wrapper = mount(LogsView, {
      global: {
        // `LogViewer` renders `Tip`, which needs the app shell's `TooltipProvider`; stub it in a bare mount.
        stubs: { Tip: { template: '<span><slot /></span>' } },
      },
    })
    await flushPromises()

    expect(pending.at(-1)?.query?.stream, 'the initial load must not filter').toBeUndefined()

    // One stream filter on the page: the viewer's own, and it is what the request carries.
    expect(wrapper.findAll('select').some(node => node.attributes('aria-label') === 'Stream'), 'a second stream filter is back').toBe(false)
    const streamButton = (label: string) => wrapper.findAll('button[aria-pressed]').find(node => node.text() === label)!

    await streamButton('err').trigger('click')
    await flushPromises()
    expect(pending.at(-1)?.query?.stream).toBe('stderr')

    await streamButton('sys').trigger('click')
    await flushPromises()
    expect(pending.at(-1)?.query?.stream).toBe('system')

    await streamButton('All').trigger('click')
    await flushPromises()
    expect(pending.at(-1)?.query?.stream).toBeUndefined()

    wrapper.unmount()
  })

  it('has one search box, and it searches the file', async () => {
    const LogsView = (await import('@/views/LogsView.vue')).default
    const wrapper = mount(LogsView, {
      global: { stubs: { Tip: { template: '<span><slot /></span>' } } },
    })
    await flushPromises()

    const boxes = wrapper.findAll('input[type="search"]')
    expect(boxes.length, 'the page draws two search boxes again').toBe(1)
    expect(boxes[0]!.attributes('placeholder')).toBe('Search the whole file')
    expect(wrapper.text(), 'developer text in the footer').not.toContain('row height')

    wrapper.unmount()
  })
})

describe('logs search box', () => {
  async function mountLogs() {
    const LogsView = (await import('@/views/LogsView.vue')).default
    const wrapper = mount(LogsView, {
      global: { stubs: { Tip: { template: '<span><slot /></span>' } } },
    })
    await flushPromises()
    return wrapper
  }

  it('is absent from the request until something is typed', async () => {
    const wrapper = await mountLogs()
    expect(pending.at(-1)?.query?.search, 'the initial load must not search').toBeUndefined()
    wrapper.unmount()
  })

  it('debounces typing into one request for the final value', async () => {
    vi.useFakeTimers()
    try {
      const wrapper = await mountLogs()
      const before = pending.length

      const input = wrapper.find('input[type="search"]')
      expect(input.exists(), 'the Logs page has no search box').toBe(true)

      for (const value of ['o', 'ou', 'out', 'outp', 'outpu'])
        await input.setValue(value)

      expect(pending.length, 'a request fired per keystroke').toBe(before)

      await vi.advanceTimersByTimeAsync(400)
      expect(pending.length).toBe(before + 1)
      expect(pending.at(-1)?.query?.search).toBe('outpu')

      await input.setValue('')
      await vi.advanceTimersByTimeAsync(400)
      expect(pending.at(-1)?.query?.search).toBeUndefined()

      wrapper.unmount()
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('shows how many lines the search looked at', async () => {
    const wrapper = await mountLogs()
    expect(wrapper.text()).not.toContain('searched')

    const api = await import('@/lib/api')
    vi.spyOn(api, 'fetchLogHistory').mockResolvedValue({
      lines: [{ ts: 1, stream: 'stdout', text: 'match' }],
      searched: 42,
    } as never)
    const input = wrapper.find('input[type="search"]')
    await input.setValue('match')
    await new Promise(resolve => setTimeout(resolve, 350))
    await flushPromises()

    expect(wrapper.text()).toContain('searched 42 lines')
    wrapper.unmount()
  })
})

describe('the searched count is cleared when leaving disk mode', () => {
  it('does not survive a switch to the live stream', async () => {
    const LogsView = (await import('@/views/LogsView.vue')).default
    const wrapper = mount(LogsView, {
      global: { stubs: { Tip: { template: '<span><slot /></span>' } } },
    })
    await flushPromises()

    const api = await import('@/lib/api')
    vi.spyOn(api, 'fetchLogHistory').mockResolvedValue({
      lines: [{ ts: 1, stream: 'stdout', text: 'hit' }],
      searched: 42,
    } as never)
    const search = wrapper.find('input[type="search"]')
    await search.setValue('hit')
    await new Promise(resolve => setTimeout(resolve, 350))
    await flushPromises()
    expect(wrapper.text()).toContain('searched 42 lines')

    const live = wrapper.findAll('button').find(button => /live/i.test(button.text()))
    if (live !== undefined)
      await live.trigger('click')
    else
      await wrapper.findAll('option').find(option => option.text().includes('Live'))?.trigger('click')
    await flushPromises()
    expect(wrapper.text(), 'live mode must not show a disk search count').not.toContain('searched')

    wrapper.unmount()
  })
})
