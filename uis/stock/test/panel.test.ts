// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import Panel from '../src/components/ui/Panel.vue'
import { cn } from '../src/lib/cn'

/** The merge must be Tailwind-aware: a plain concat yields `p-4 p-0`, where CSS order decides. */
function classesOf(wrapper: ReturnType<typeof mount>): string {
  return wrapper.find('section').classes().join(' ')
}

describe('the panel container', () => {
  it('pads by default and drops the padding when told not to', () => {
    expect(classesOf(mount(Panel))).toContain('p-4')
    expect(classesOf(mount(Panel, { props: { padded: false } }))).not.toContain('p-4')
  })

  it('lets a caller override the default padding, losing the default', () => {
    const merged = classesOf(mount(Panel, { props: { class: 'p-0' } }))
    expect(merged).toContain('p-0')
    expect(merged).not.toContain('p-4')
  })

  it('keeps a caller class that does not conflict', () => {
    expect(classesOf(mount(Panel, { props: { class: 'mt-2' } }))).toContain('mt-2')
  })

  it('merges through the shared helper, not a second implementation', () => {
    const props = { class: 'p-0' }
    const merged = classesOf(mount(Panel, { props }))
    expect(merged).toBe(cn('rounded-panel border border-line bg-panel shadow-card', true && 'p-4', props.class))
  })
})
