// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { defineComponent, h, nextTick, ref } from 'vue'
import { closeTopModal, modalDepth, modalOpen, useModalLayer } from '../src/composables/useModalLayer'

/** An open overlay owns the keyboard: the topmost layer takes Escape, and shell shortcuts stay quiet behind it. */
describe('useModalLayer', () => {
  /** A component whose open state is a ref the test drives, counting how often it is closed. */
  function layer(initial: boolean) {
    const open = ref(initial)
    const closes = ref(0)
    const host = defineComponent({
      setup() {
        useModalLayer(() => open.value, () => { closes.value++ })
        return () => h('div')
      },
    })
    return { open, closes, wrapper: mount(host) }
  }

  it('is not open until a layer registers, and closes the topmost one only', async () => {
    expect(modalOpen()).toBe(false)
    expect(closeTopModal()).toBe(false)
    expect(modalDepth.value).toBe(0)

    const first = layer(true)
    const second = layer(true)
    expect(modalDepth.value).toBe(2)
    expect(modalOpen()).toBe(true)

    expect(closeTopModal()).toBe(true)
    expect(second.closes.value).toBe(1)
    expect(first.closes.value).toBe(0)

    // Closing the overlay is what unregisters it — the top of the stack is then the page's own.
    second.open.value = false
    await nextTick()
    expect(closeTopModal()).toBe(true)
    expect(first.closes.value).toBe(1)

    first.open.value = false
    await nextTick()
    expect(modalOpen()).toBe(false)
    expect(closeTopModal()).toBe(false)

    first.wrapper.unmount()
    second.wrapper.unmount()
  })

  it('registers on open and leaves on close, so the refusal follows the overlay', async () => {
    const { open, wrapper } = layer(false)
    expect(modalOpen()).toBe(false)

    open.value = true
    await nextTick()
    expect(modalOpen()).toBe(true)
    expect(modalDepth.value).toBe(1)

    open.value = false
    await nextTick()
    expect(modalOpen()).toBe(false)
    expect(modalDepth.value).toBe(0)

    wrapper.unmount()
  })

  it('unregisters when the component goes away while still open', () => {
    const { wrapper } = layer(true)
    expect(modalOpen()).toBe(true)
    wrapper.unmount()
    expect(modalOpen()).toBe(false)
    expect(modalDepth.value).toBe(0)
  })
})
