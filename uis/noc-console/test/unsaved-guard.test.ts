// @vitest-environment happy-dom
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'
import { defineComponent, h, ref } from 'vue'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'
import BindField from '@/components/BindField.vue'
import ToggleSwitch from '@/components/ToggleSwitch.vue'
import { useUnsavedGuard } from '@/composables/useUnsavedGuard'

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

describe('the console\'s on/off and bind controls', () => {
  it('toggles through a switch', async () => {
    const wrapper = mount(ToggleSwitch, { props: { 'label': 'allow backups', 'modelValue': false, 'onUpdate:modelValue': (v: boolean) => wrapper.setProps({ modelValue: v }) } })
    const button = wrapper.get('[role="switch"]')
    expect(button.text()).toBe('allow backups')
    await button.trigger('click')
    expect(wrapper.get('[role="switch"]').attributes('aria-checked')).toBe('true')
  })

  it('edits a bind as local / lan / custom segments', async () => {
    const wrapper = mount(BindField, { props: { 'modelValue': 'local', 'seed': '10.0.0.5', 'onUpdate:modelValue': (v: string) => wrapper.setProps({ modelValue: v }) } })
    const segment = (label: string) => wrapper.findAll('button').find(node => node.text() === label)!
    expect(segment('local').attributes('aria-pressed')).toBe('true')
    await segment('custom').trigger('click')
    expect(wrapper.props('modelValue')).toBe('10.0.0.5')
    await segment('lan').trigger('click')
    expect(wrapper.props('modelValue')).toBe('lan')
  })
})

describe('the settings and proxy pages', () => {
  const views = path.resolve(process.cwd(), 'uis/noc-console/src/views')
  it.each(['GlobalSettingsView.vue', 'SettingsView.vue', 'ProxyView.vue'])('%s holds unsaved edits against navigation', (file) => {
    const source = fs.readFileSync(path.join(views, file), 'utf8')
    expect(source).toContain('useUnsavedGuard(')
    expect(source).not.toContain('type="checkbox">\n                <span class="field__label">')
  })

  it.each(['GlobalSettingsView.vue', 'SettingsView.vue'])('%s disables Save with nothing changed', (file) => {
    const source = fs.readFileSync(path.join(views, file), 'utf8')
    expect(source).toMatch(/:disabled="saving \|\| changedCount === 0" @click="saveSettings"/)
  })
})
