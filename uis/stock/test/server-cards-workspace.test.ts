// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { expect, it, vi } from 'vitest'
import { nextTick, ref } from 'vue'

const activeId = ref('default')
vi.mock('@/composables/useWorkspaces', () => ({
  useWorkspaces: () => ({ activeId, servers: ref([{ id: 'web', status: 'running', config: {} }]), selected: ref(null), seriesOf: () => undefined }),
}))
vi.mock('@/composables/useControlPlane', () => ({
  useControlPlane: () => ({ appState: ref({}), now: ref(0) }),
}))

const View = (await import('../src/views/ServersView.vue')).default

/** A card keeps a failed deploy's output, so it must not live on as another workspace's server of the same id. */
it('gives each workspace its own card for one server id', async () => {
  const mounted = vi.fn()
  mount(View, { shallow: true, global: { stubs: { ServerCard: { template: '<i />', mounted } } } })
  expect(mounted).toHaveBeenCalledTimes(1)
  activeId.value = 'staging'
  await nextTick()
  expect(mounted).toHaveBeenCalledTimes(2)
})
