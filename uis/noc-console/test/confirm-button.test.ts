// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { nextTick } from 'vue'
import ConfirmButton from '../src/components/ConfirmButton.vue'

/** Confirms in a separate target inside a sheet, never by re-arming the same button, which a double click fires. */
describe('confirmButton', () => {
  it('does not fire on a rapid second click', async () => {
    const wrapper = mount(ConfirmButton, { props: { label: 'delete', confirmLabel: 'confirm', tone: 'danger' } })

    const trigger = wrapper.find('button')
    expect(trigger.text()).toBe('delete')
    expect(wrapper.findAll('button').map(button => button.text())).not.toContain('confirm')

    await trigger.trigger('click')
    await trigger.trigger('click')
    await nextTick()

    expect(wrapper.emitted('confirm')).toBeUndefined()

    wrapper.unmount()
  })

  it('confirms only from the button inside the sheet', async () => {
    const wrapper = mount(ConfirmButton, {
      props: { label: 'delete', confirmLabel: 'Confirm delete', title: 'Delete it?', hint: 'this cannot be undone' },
    })

    await wrapper.find('button').trigger('click')
    await nextTick()

    expect(wrapper.text()).toContain('Delete it?')
    expect(wrapper.text()).toContain('this cannot be undone')
    const texts = wrapper.findAll('button').map(button => button.text())
    expect(texts.indexOf('cancel')).toBeLessThan(texts.indexOf('Confirm delete'))

    await wrapper.findAll('button').find(button => button.text() === 'Confirm delete')!.trigger('click')
    expect(wrapper.emitted('confirm')).toHaveLength(1)

    wrapper.unmount()
  })

  it('closes without confirming when cancelled', async () => {
    const wrapper = mount(ConfirmButton, { props: { label: 'delete', confirmLabel: 'Confirm delete' } })

    await wrapper.find('button').trigger('click')
    await nextTick()
    await wrapper.findAll('button').find(button => button.text() === 'cancel')!.trigger('click')
    await nextTick()

    expect(wrapper.emitted('confirm')).toBeUndefined()
    expect(wrapper.findAll('button').map(button => button.text())).toEqual(['delete'])

    wrapper.unmount()
  })
})
