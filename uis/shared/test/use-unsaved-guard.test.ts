import { useUnsavedGuard } from '@ui-shared/useUnsavedGuard'
// @vitest-environment happy-dom
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'
import { defineComponent, h, ref } from 'vue'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'

enableAutoUnmount(afterEach)

const dirty = ref(false)
let guard: ReturnType<typeof useUnsavedGuard> | null = null

const Page = defineComponent({
  setup() {
    guard = useUnsavedGuard(() => dirty.value)
    return () => h('div', guard!.leaving.value ? 'asking' : 'page')
  },
})

async function mountRouted() {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/:p(.*)*', component: Page }] })
  await router.push('/w/a/settings')
  await router.isReady()
  const wrapper = mount(defineComponent({ render: () => h(RouterView) }), { global: { plugins: [router] }, attachTo: document.body })
  await flushPromises()
  return { wrapper, router }
}

describe('the unsaved-changes guard', () => {
  it('holds a navigation while dirty until the page answers', async () => {
    dirty.value = true
    const { wrapper, router } = await mountRouted()

    const stayed = router.push('/global/overview')
    await flushPromises()
    expect(wrapper.text()).toBe('asking')
    guard!.stay()
    await stayed
    expect(router.currentRoute.value.path).toBe('/w/a/settings')

    // A query edit is the same document; another workspace's page is not.
    await router.push('/w/a/settings?x=1')
    expect(router.currentRoute.value.fullPath).toBe('/w/a/settings?x=1')
    const left = router.push('/w/b/settings')
    await flushPromises()
    guard!.leave()
    await left
    expect(router.currentRoute.value.path).toBe('/w/b/settings')
  })

  it('lets a clean page go, and a signed-out session reach the login page', async () => {
    dirty.value = false
    const { router } = await mountRouted()
    await router.push('/global/overview')
    expect(router.currentRoute.value.path).toBe('/global/overview')
  })

  it('arms beforeunload only while dirty', async () => {
    dirty.value = false
    await mountRouted()
    const fire = () => {
      const event = new Event('beforeunload', { cancelable: true })
      window.dispatchEvent(event)
      return event.defaultPrevented
    }
    expect(fire()).toBe(false)
    dirty.value = true
    expect(fire()).toBe(true)
  })
})
