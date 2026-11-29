// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { nextTick } from 'vue'
import ConfirmButton from '../src/components/settings/ConfirmButton.vue'

/** The popover content is portalled to `document.body`, so query that rather than the wrapper. */
const panelButtons = (): HTMLButtonElement[] => [...document.body.querySelectorAll('button')]
const byText = (text: string): HTMLButtonElement | undefined => panelButtons().find(button => button.textContent?.trim() === text)

describe('confirmButton', () => {
  it('does not fire on a rapid second click', async () => {
    const wrapper = mount(ConfirmButton, { props: { label: 'Delete', confirmLabel: 'Confirm delete' } })

    const trigger = wrapper.find('button')
    expect(trigger.text()).toBe('Delete')
    expect(byText('Confirm delete')).toBeUndefined()

    await trigger.trigger('click')
    await trigger.trigger('click')
    await nextTick()

    expect(wrapper.emitted('confirm')).toBeUndefined()

    wrapper.unmount()
  })

  it('fires only from the destructive button inside the popover', async () => {
    const wrapper = mount(ConfirmButton, {
      props: { label: 'Delete', confirmLabel: 'Confirm delete', title: 'Delete this archive?', hint: 'It cannot be recovered.' },
    })

    await wrapper.find('button').trigger('click')
    await nextTick()

    expect(document.body.textContent).toContain('Delete this archive?')
    expect(document.body.textContent).toContain('It cannot be recovered.')

    const ordered = panelButtons().map(button => button.textContent?.trim())
    expect(ordered.indexOf('Cancel')).toBeGreaterThanOrEqual(0)
    expect(ordered.indexOf('Cancel')).toBeLessThan(ordered.indexOf('Confirm delete'))

    byText('Confirm delete')!.click()
    await nextTick()
    expect(wrapper.emitted('confirm')).toHaveLength(1)

    wrapper.unmount()
  })

  it('offers an alternative action beside the confirm, as its own event', async () => {
    const wrapper = mount(ConfirmButton, {
      props: { label: 'Stop all', confirmLabel: 'Ignore', alternativeLabel: 'With persistent', title: 'Stop every server?' },
    })

    await wrapper.find('button').trigger('click')
    await nextTick()

    const ordered = panelButtons().map(button => button.textContent?.trim())
    expect(ordered.indexOf('Ignore')).toBeLessThan(ordered.indexOf('With persistent'))

    byText('With persistent')!.click()
    await nextTick()
    expect(wrapper.emitted('alternative')).toHaveLength(1)
    expect(wrapper.emitted('confirm')).toBeUndefined()

    wrapper.unmount()
  })

  it('carries the busy state onto the trigger', () => {
    const wrapper = mount(ConfirmButton, { props: { label: 'Delete', loading: true } })
    expect(wrapper.find('button').attributes('disabled')).toBeDefined()
    wrapper.unmount()
  })
})
