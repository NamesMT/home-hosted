// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, ref } from 'vue'
import { routeLocationKey } from 'vue-router'

/**
 * The download link shows only for a file the panel lists: `<id>.log` may not exist yet and answers 404.
 * Mounted because the defect was the gate, not the helper.
 */
const servers = ref<Array<Record<string, unknown>>>([])

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return {
    ...actual,
    fetchLogServers: async () => servers.value,
    fetchLogHistory: async () => ({ lines: [], searched: null }),
    clearLogs: async () => ({}),
  }
})
vi.mock('@/composables/useControlPlane', () => ({
  resetLogs: () => {},
  unwatchLogs: () => {},
  watchLogs: () => [],
}))
vi.mock('@/composables/useUi', () => ({ selectedId: ref('python'), flash: () => {}, useUi: () => ({ selectedId: ref('python') }) }))
// Keep the module's own exports and stub only the two that register against the real shell:
// a hand-written mock loses every new export.
vi.mock('@/composables/useKeymap', async importOriginal => ({
  ...(await importOriginal<typeof import('../src/composables/useKeymap')>()),
  useKeyHandler: () => {},
  useKeyHints: () => {},
}))
vi.mock('@/composables/useWorkspaces', () => ({
  useWorkspaces: () => ({
    activeId: computed(() => 'default'),
    workspaces: ref([{ id: 'default', label: 'Default', servers: [] }]),
    selected: computed(() => ({ id: 'default', label: 'Default', servers: [] })),
    serversOf: () => [],
  }),
}))

function entry(files: Array<{ name: string, sizeBytes: number }>) {
  return {
    serverId: 'python',
    label: 'Python server',
    status: 'stopped',
    enabled: true,
    sizeBytes: files.reduce((sum, file) => sum + file.sizeBytes, 0),
    files,
  }
}

beforeEach(() => {
  servers.value = []
})

describe('the log download link', () => {
  it('is absent when persistence is on but no file exists', async () => {
    servers.value = [entry([])]
    const LogsView = (await import('@/views/LogsView.vue')).default
    const wrapper = mount(LogsView)
    await flushPromises()

    const link = wrapper.findAll('a').find(node => (node.attributes('href') ?? '').includes('/download'))
    expect(link, 'a download link must not be offered for a file the panel does not hold').toBeUndefined()
    expect(wrapper.text()).not.toContain('download python.log')

    wrapper.unmount()
  })

  it('names the listed file once one exists', async () => {
    servers.value = [entry([{ name: 'python.log', sizeBytes: 12 }])]
    const LogsView = (await import('@/views/LogsView.vue')).default
    const wrapper = mount(LogsView)
    await flushPromises()

    const link = wrapper.findAll('a').find(node => (node.attributes('href') ?? '').includes('/download'))
    expect(link, 'a listed file is downloadable').toBeDefined()
    expect(link!.attributes('href')).toContain('file=python.log')
    expect(link!.text()).toContain('download python.log')

    wrapper.unmount()
  })
})

it('selects the linked server instead of a different previous selection', async () => {
  servers.value = [
    entry([{ name: 'python.log', sizeBytes: 12 }]),
    { ...entry([{ name: 'web.log', sizeBytes: 18 }]), serverId: 'web' },
  ]
  const LogsView = (await import('@/views/LogsView.vue')).default
  const wrapper = mount(LogsView, { global: { provide: { [routeLocationKey]: { query: { server: 'web' } } } } })
  await flushPromises()
  expect(wrapper.text()).toContain('download web.log')
  wrapper.unmount()
})
