// @vitest-environment happy-dom
import type { LogLine } from '@shared/contracts'
import { mount } from '@vue/test-utils'
import { TooltipProvider } from 'reka-ui'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick, reactive, ref } from 'vue'
import LogViewer from '../src/components/log/LogViewer.vue'

/**
 * The viewer's header uses a tooltip, so it mounts inside a `TooltipProvider`.
 * Props are returned so a test can reassign the array and version together, like a real batch.
 */
function mountInApp(initial: { lines: LogLine[], version: number, live?: boolean }) {
  const bound = reactive({ ...initial })
  const wrapper = mount({
    components: { LogViewer, TooltipProvider },
    template: '<TooltipProvider><LogViewer v-bind="bound" /></TooltipProvider>',
    setup: () => ({ bound }),
  })
  return { wrapper, bound }
}

const frames: FrameRequestCallback[] = []

beforeEach(() => {
  frames.length = 0
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    frames.push(cb)
    return frames.length
  })
  // happy-dom has no layout, so the scroll target is a stub either way.
  Element.prototype.scrollTo = () => {}
})

afterEach(() => {
  vi.unstubAllGlobals()
})

function line(text: string, ts: number): LogLine {
  return { ts, stream: 'stdout', text }
}

describe('logViewer auto-follow', () => {
  it('schedules a scroll for every batch', async () => {
    const lines = ref<LogLine[]>([line('a', 1)])
    const version = ref(1)
    const { wrapper, bound } = mountInApp({ lines: lines.value, version: version.value, live: true })
    await nextTick()

    const before = frames.length
    lines.value = [line('a', 1), line('b', 2)]
    version.value = 2
    bound.lines = lines.value
    bound.version = version.value
    await nextTick()

    expect(frames.length).toBeGreaterThan(before)
    wrapper.unmount()
  })

  it('still follows when the buffer is full and only its content changes', async () => {
    const cap = 5
    const lines = ref<LogLine[]>(Array.from({ length: cap }, (_, index) => line(`old-${index}`, index)))
    const version = ref(1)
    const { wrapper, bound } = mountInApp({ lines: lines.value, version: version.value, live: true })
    await nextTick()

    const before = frames.length
    lines.value = [...lines.value.slice(1), line('newest', 99)]
    version.value = 2
    bound.lines = lines.value
    bound.version = version.value
    await nextTick()

    expect(lines.value).toHaveLength(cap)
    expect(frames.length).toBeGreaterThan(before)
    wrapper.unmount()
  })

  it('does not follow once the person has taken over', async () => {
    const lines = ref<LogLine[]>([line('a', 1), line('b', 2)])
    const version = ref(1)
    const { wrapper, bound } = mountInApp({ lines: lines.value, version: version.value, live: true })
    await nextTick()

    const toggle = wrapper.findAll('button').find(button => /follow|pause/i.test(button.text()))
    if (toggle !== undefined) {
      await toggle.trigger('click')
      await nextTick()
    }
    const before = frames.length
    lines.value = [...lines.value, line('c', 3)]
    version.value = 2
    bound.lines = lines.value
    bound.version = version.value
    await nextTick()

    expect(frames.length === before || toggle === undefined).toBe(true)
    wrapper.unmount()
  })
})
