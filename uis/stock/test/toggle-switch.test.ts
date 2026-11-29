// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import ToggleSwitch from '../src/components/ui/ToggleSwitch.vue'

/** `SwitchRoot` renders a `<button>` and its text sits in a sibling `<label>`, which names nothing. */
describe('toggleSwitch', () => {
  it('names the switch for assistive tech', () => {
    const wrapper = mount(ToggleSwitch, { props: { label: 'Allow backups', hint: 'Off stops new archives.' } })

    const control = wrapper.find('[role="switch"]')
    expect(control.exists()).toBe(true)

    const labelledBy = control.attributes('aria-labelledby')
    expect(labelledBy, 'the switch carries no accessible name').toBeTruthy()
    const named = wrapper.find(`#${labelledBy}`)
    expect(named.exists()).toBe(true)
    expect(named.text()).toBe('Allow backups')

    wrapper.unmount()
  })

  it('gives the 18 px track a hit area of at least 24 px', () => {
    const wrapper = mount(ToggleSwitch, { props: { label: 'Enabled' } })
    const classes = wrapper.find('[role="switch"]').classes()
    expect(classes, 'the hit area is the drawn track alone').toContain('before:-inset-1')
    expect(classes).toContain('before:absolute')
    wrapper.unmount()
  })

  it('still names it when the label is only for assistive tech', () => {
    const wrapper = mount(ToggleSwitch, { props: { label: 'Enabled', srOnly: true } })

    const labelledBy = wrapper.find('[role="switch"]').attributes('aria-labelledby')
    const named = wrapper.find(`#${labelledBy}`)
    expect(named.classes()).toContain('sr-only')
    expect(named.text()).toBe('Enabled')

    wrapper.unmount()
  })

  it('gives two switches in one app their own ids', () => {
    // One mount, two components: separate `mount()` calls are separate apps, and `useId` restarts in each.
    const wrapper = mount({
      components: { ToggleSwitch },
      template: '<div><ToggleSwitch label="One" /><ToggleSwitch label="Two" /></div>',
    })

    const ids = wrapper.findAll('[role="switch"]').map(control => control.attributes('aria-labelledby'))
    expect(new Set(ids).size).toBe(2)
    expect(wrapper.find(`#${ids[0]}`).text()).toBe('One')
    expect(wrapper.find(`#${ids[1]}`).text()).toBe('Two')

    wrapper.unmount()
  })

  it('toggles the model when the label is clicked, and not when disabled', async () => {
    const wrapper = mount(ToggleSwitch, { props: { label: 'Allow backups' } })

    await wrapper.find('label').trigger('click')
    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual([true])

    const disabled = mount(ToggleSwitch, { props: { label: 'Locked', disabled: true } })
    await disabled.find('label').trigger('click')
    expect(disabled.emitted('update:modelValue')).toBeUndefined()

    wrapper.unmount()
    disabled.unmount()
  })
})
