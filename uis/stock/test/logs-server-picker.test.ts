// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'

const pending: Array<{ id: string, query?: Record<string, unknown> }> = []

// No files: a rendered download link reaches the mocked API namespace from the template and aborts the mount.
const SERVERS = [
  { serverId: 'python', label: 'Python server', status: 'running', enabled: true, sizeBytes: 0, files: [] },
  { serverId: 'web', label: 'Web frontend', status: 'stopped', enabled: true, sizeBytes: 0, files: [] },
  { serverId: 'worker', label: 'Worker', status: 'crashed', enabled: true, sizeBytes: 0, files: [] },
]

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return {
    ...actual,
    fetchLogHistory: (id: string, query: Record<string, unknown>) => {
      pending.push({ id, query })
      return Promise.resolve({ lines: [], searched: null })
    },
    fetchLogServers: async () => SERVERS,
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
  useRouter: () => ({ replace: () => {}, push: () => {} }),
  RouterLink: { template: '<a><slot /></a>' },
}))

beforeEach(() => {
  pending.length = 0
})

async function mountLogs() {
  const LogsView = (await import('@/views/LogsView.vue')).default
  const wrapper = mount(LogsView, {
    global: { stubs: { Tip: { template: '<span><slot /></span>' } } },
  })
  await flushPromises()
  return wrapper
}

describe('logs server picker', () => {
  it('offers every server the rail lists, not only the first', async () => {
    const wrapper = await mountLogs()

    const picker = wrapper.findAll('select').find(node => node.attributes('aria-label') === 'Server')
    expect(picker, 'the narrow Logs page has no server picker').toBeDefined()

    const options = picker!.findAll('option').map(option => option.text())
    expect(options).toEqual(['Python server', 'Web frontend', 'Worker'])

    wrapper.unmount()
  })

  it('is the rail\'s list, hidden above `md` rather than absent', async () => {
    const wrapper = await mountLogs()

    const picker = wrapper.findAll('select').find(node => node.attributes('aria-label') === 'Server')
    expect(picker!.classes().join(' ')).toContain('md:hidden')

    const heading = wrapper.findAll('h1').find(node => node.text().includes('Python server'))
    expect(heading, 'the header must still name the shown server above `md`').toBeDefined()
    const headingBox = heading!.element.parentElement!
    // Visually hidden below `md`, not removed: it is the page's only `<h1>`.
    expect(headingBox.className).toContain('max-md:sr-only')

    wrapper.unmount()
  })

  it('switches the shown server and refetches its tail', async () => {
    const wrapper = await mountLogs()

    expect(pending.at(-1)?.id, 'the page must open on the first server').toBe('python')

    const picker = wrapper.findAll('select').find(node => node.attributes('aria-label') === 'Server')
    await picker!.setValue('web')
    await flushPromises()

    expect(pending.at(-1)?.id, 'choosing a server must fetch that server\'s tail').toBe('web')

    expect(wrapper.text()).toContain('Web frontend')

    wrapper.unmount()
  })
})
