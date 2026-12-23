import { useUnsavedGuard } from '@ui-shared/useUnsavedGuard'
// @vitest-environment happy-dom
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'
import { useReviewSheet } from '@/composables/useReviewSheet'
import { changesOpen } from '@/composables/useUi'

enableAutoUnmount(afterEach)

const save = vi.fn(async () => {})
let guard: ReturnType<typeof useUnsavedGuard>
let sheet: ReturnType<typeof useReviewSheet>

const Page = defineComponent({
  setup() {
    guard = useUnsavedGuard(() => true)
    sheet = useReviewSheet(guard, save)
    return () => h('div')
  },
})

async function leavePage() {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/edited', component: Page }, { path: '/next', component: { render: () => null } }] })
  await router.push('/edited')
  mount(defineComponent({ render: () => h(RouterView) }), { global: { plugins: [router] } })
  await flushPromises()
  const navigation = router.push('/next')
  await flushPromises()
  return { router, navigation }
}

it('asks in the sheet, and closing the sheet stays on the page', async () => {
  const { router, navigation } = await leavePage()
  expect(changesOpen.value).toBe(true)
  // Esc and a click outside write the flag, as the shell does.
  changesOpen.value = false
  await navigation
  expect(router.currentRoute.value.path).toBe('/edited')
})

it('leaves when the person discards, although that closes the sheet too', async () => {
  const { router, navigation } = await leavePage()
  sheet.closeChanges()
  guard.leave()
  await navigation
  expect(router.currentRoute.value.path).toBe('/next')
  expect(save).not.toHaveBeenCalled()
})
