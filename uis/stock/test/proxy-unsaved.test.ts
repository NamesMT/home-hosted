// @vitest-environment happy-dom
import type { ProxyView } from '@shared/contracts'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { computed, defineComponent, h } from 'vue'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'

/** The proxy page saves its policy on Save while the engine buttons act at once; it must say which. */

const VIEW = {
  config: { enabled: false, engine: 'caddy', httpPort: 80, httpsPort: 443, email: '', staging: false, dns01: { enabled: false, resolvers: [] }, certificates: [], routes: [] },
  engine: { id: 'caddy', installed: true, version: '2.8.4', source: 'download', path: '/tmp/hh-caddy', bytes: 1, error: null },
  engines: [{ id: 'caddy', label: 'Caddy', docsUrl: 'https://caddyserver.com/docs', releaseUrl: 'https://github.com/caddyserver/caddy/releases' }],
  status: { state: 'off', pid: null, urls: [], certExpiryDays: null, since: null, lastError: null },
  routes: [],
  certificates: [],
  dnsAccounts: [],
} as unknown as ProxyView

vi.mock('@/composables/useControlPlane', () => ({
  useControlPlane: () => ({
    proxy: computed(() => VIEW),
    workspaces: computed(() => []),
    refresh: async () => {},
  }),
}))

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return { ...actual, patchProxy: async () => ({ ...VIEW, applyError: 'listen tcp :80: bind: permission denied' }) }
})

enableAutoUnmount(afterEach)

async function mountPage() {
  const Page = (await import('@/views/ProxyView.vue')).default
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/:p(.*)*', component: Page }] })
  await router.push('/proxy')
  await router.isReady()
  const wrapper = mount(defineComponent({ render: () => h(RouterView) }), { global: { plugins: [router] }, attachTo: document.body })
  await flushPromises()
  return { wrapper, router }
}

function bodyButton(label: string): HTMLButtonElement {
  const button = [...document.body.querySelectorAll('button')].find(node => node.textContent?.trim() === label)
  if (button === undefined)
    throw new Error(`no button "${label}"`)
  return button
}

describe('the proxy page marks what waits for Save', () => {
  it('badges the listener and rewords the run switch once it is flipped', async () => {
    const { wrapper } = await mountPage()
    expect(wrapper.text()).not.toContain('Pending save')

    await wrapper.get('[role="switch"]').trigger('click')
    await flushPromises()

    expect(wrapper.text()).toContain('Pending save')
    expect(wrapper.text()).toContain('Not applied yet')
  })
})

describe('leaving the proxy page with unsaved edits', () => {
  it('asks, keeps the edits on Stay, and leaves on Discard and leave', async () => {
    const { wrapper, router } = await mountPage()
    await wrapper.get('[role="switch"]').trigger('click')
    await flushPromises()

    const stayed = router.push('/elsewhere')
    await vi.waitFor(() => expect(document.body.textContent).toContain('Leave this page?'))
    bodyButton('Stay on this page').click()
    await stayed
    expect(router.currentRoute.value.path).toBe('/proxy')

    const left = router.push('/elsewhere')
    await vi.waitFor(() => expect(document.body.textContent).toContain('Leave this page?'))
    bodyButton('Discard and leave').click()
    await left
    expect(router.currentRoute.value.path).toBe('/elsewhere')
  })

  it('leaves at once with nothing pending', async () => {
    const { router } = await mountPage()
    await router.push('/elsewhere')
    expect(router.currentRoute.value.path).toBe('/elsewhere')
    expect(document.body.textContent).not.toContain('Leave this page?')
  })
})

describe('a save the engine did not apply', () => {
  it('says it was saved and names why the engine refused it', async () => {
    const { wrapper } = await mountPage()
    await wrapper.get('[role="switch"]').trigger('click')
    await flushPromises()
    await wrapper.findAll('button').find(node => node.text() === 'Save settings')!.trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('Saved, but the engine did not apply it: listen tcp :80: bind: permission denied')
  })
})
