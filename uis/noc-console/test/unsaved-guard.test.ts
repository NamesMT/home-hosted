// @vitest-environment happy-dom
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { enableAutoUnmount, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'
import BindField from '@/components/BindField.vue'
import ToggleSwitch from '@/components/ToggleSwitch.vue'

enableAutoUnmount(afterEach)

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
