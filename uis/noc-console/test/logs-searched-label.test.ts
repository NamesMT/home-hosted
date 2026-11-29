// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, ref } from 'vue'

/** "searched n lines" describes the last disk search, so it must not show in live mode or outlive its request. */
const pending: Array<{ resolve: (value: unknown) => void }> = []
const selectedId = ref<string | null>('alpha')

/** `activeId` is a computed over the workspace list, as in the real composable; a changing ref wipes the list. */
const workspaces = ref([{ id: 'default', label: 'Default', servers: [] }])
const selectedWorkspaceId = ref('default')

vi.mock('@/lib/api', () => ({
  fetchLogHistory: () => new Promise((resolve) => { pending.push({ resolve }) }),
  // `enabled: false` keeps the download link out: it reads `api.logDownloadUrl` off the mock, which Vue throws on.
  fetchLogServers: async () => [{
    serverId: 'alpha',
    label: 'alpha',
    status: 'running',
    enabled: false,
    sizeBytes: 10,
    files: [],
  }],
  clearLogs: async () => ({}),
}))
vi.mock('@/composables/useControlPlane', () => ({
  resetLogs: () => {},
  unwatchLogs: () => {},
  watchLogs: () => [],
}))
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
    activeId: computed(() => selectedWorkspaceId.value),
    workspaces,
    selected: computed(() => workspaces.value.find(w => w.id === selectedWorkspaceId.value) ?? null),
    serversOf: () => [],
  }),
}))

beforeEach(() => {
  pending.length = 0
  selectedId.value = 'alpha'
})

describe('the searched label', () => {
  it('shows in disk mode, and is gone in live mode', async () => {
    const LogsView = (await import('@/views/LogsView.vue')).default
    const wrapper = mount(LogsView)
    await flushPromises()

    expect(pending.length, 'no log request was made').toBeGreaterThan(0)
    for (const entry of pending.splice(0))
      entry.resolve({ lines: [{ ts: 1, stream: 'stdout', text: 'hit' }], searched: 5000 })
    await flushPromises()
    expect(wrapper.text(), 'disk mode should report how much was searched').toContain('searched 5000 lines')

    const source = wrapper.findAll('select').find(node => node.attributes('title') === 'source')
    expect(source, 'no source control').toBeDefined()
    await source!.setValue('live')
    await flushPromises()
    expect(wrapper.text(), 'live mode must not claim a search it is not doing').not.toContain('searched')

    wrapper.unmount()
  })
})
