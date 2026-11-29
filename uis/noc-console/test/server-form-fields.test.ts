// @vitest-environment happy-dom
import type { DOMWrapper, VueWrapper } from '@vue/test-utils'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { nextTick, reactive } from 'vue'
import ServerFormFields from '../src/components/ServerFormFields.vue'

/** Pins the wiring; the catalogue itself is pinned as data in `server-form.test.ts`. */
function mountForm(variant: 'sheet' | 'page', over: Record<string, string | boolean> = {}) {
  const form = reactive<Record<string, string | boolean>>(over)
  const wrapper = mount(ServerFormFields, {
    props: { variant, form },
    slots: { lifecycle: '<div class="lifecycle-slot" />' },
  })
  return { wrapper, form }
}

/** `within` scopes the search: `command` labels both the process and the bootstrap field. */
function fieldInput(wrapper: VueWrapper, label: string, within?: DOMWrapper<Element>) {
  const root = within ?? (wrapper as unknown as DOMWrapper<Element>)
  const field = root.findAll('label').find(node => node.find('.field__label').exists() && node.text().includes(label))
  if (!field)
    throw new Error(`no field labelled “${label}” was rendered`)
  return field
}

describe('the shared server form', () => {
  it('renders the sheet’s fields, with the lifecycle slot where the dialog wants it', () => {
    const { wrapper } = mountForm('sheet', { id: '', label: '', command: '', bootstrapEnabled: false, logBufferLines: '' })
    expect(wrapper.find('input').exists()).toBe(true)
    expect(wrapper.text()).toContain('id')
    expect(wrapper.find('.lifecycle-slot').exists()).toBe(true)
    wrapper.unmount()
  })

  /** The fold is part of the sheet's shape, not the field catalogue, so nothing else pins it. */
  it('keeps the everyday grid outside the fold, in the dialog’s own order', () => {
    const { wrapper } = mountForm('sheet', { id: '', label: '', command: '', bootstrapEnabled: false, logBufferLines: '' })
    const root = wrapper.element as HTMLElement
    const [leading, folded] = Array.from(root.children)

    expect(leading!.tagName).toBe('DIV')
    expect(leading!.className).toBe('grid')
    expect(folded!.tagName).toBe('DETAILS')
    expect(folded!.className).toBe('advanced')
    expect(leading!.querySelector('summary')).toBeNull()

    // `command` also names the bootstrap box, so compare by position rather than text.
    const labels = Array.from(leading!.querySelectorAll('.field__label')).map(node => node.textContent)
    expect(labels).toEqual([
      'id',
      'label',
      'command',
      'args — space separated',
      'cwd',
      'port',
      'bind',
      'start with the panel',
      'persistent',
    ])
    wrapper.unmount()
  })

  it('renders the page’s panes, and the readout only where the page places it', () => {
    const { wrapper } = mountForm('page', { label: '', port: '', bind: 'local' })
    expect(wrapper.findAll('.pane').length).toBeGreaterThan(0)
    const readout = fieldInput(wrapper, 'live bind address')
    expect(readout.find('input').attributes('disabled')).toBeDefined()
    expect(fieldInput(wrapper, 'live bind address')).toBeTruthy()
    wrapper.unmount()
  })

  it('writes an edit back into the entry point’s own form object', async () => {
    const { wrapper, form } = mountForm('sheet', { id: '', label: '', command: '' })
    await fieldInput(wrapper, 'label').find('input').setValue('renamed')
    expect(form.label).toBe('renamed')
    wrapper.unmount()
  })

  it('toggles a checkbox field through to the form object', async () => {
    const { wrapper, form } = mountForm('sheet', { autostart: false, label: '', id: '', command: '' })
    await fieldInput(wrapper, 'start with the panel').find('input').setValue(true)
    expect(form.autostart).toBe(true)
    wrapper.unmount()
  })

  it('draws a checkbox field as one tick, with no second input beside it', () => {
    const { wrapper } = mountForm('page', { enabled: true, autostart: false })
    for (const label of ['enabled', 'start with the panel']) {
      const field = fieldInput(wrapper, label)
      const inputs = field.findAll('input')
      expect(inputs.length, `“${label}” must be one control`).toBe(1)
      expect(inputs[0]!.attributes('type')).toBe('checkbox')
    }
    wrapper.unmount()
  })

  it('keeps a checkbox field’s hint, after the label', () => {
    const { wrapper } = mountForm('sheet', { backupIgnoreGenerated: true })
    const field = fieldInput(wrapper, 'ignore known generated files')
    const hint = field.find('.field__hint')
    expect(hint.exists()).toBe(true)
    expect(hint.text()).toContain('nothing restores from them')
    const order = [...field.element.children].map(node => node.className)
    expect(order.indexOf('field__hint')).toBeGreaterThan(order.indexOf('field__label'))
    wrapper.unmount()
  })

  it('disables the bootstrap boxes until the section’s own toggle is on', async () => {
    const { wrapper, form } = mountForm('sheet', { bootstrapEnabled: false, bootstrapCommand: '' })
    // Scoped to the bootstrap group: the process \`command\` above it must stay enabled.
    const bootstrap = wrapper.findAll('.group').find(node => node.text().includes('bootstrap'))!
    expect(fieldInput(wrapper, 'command', bootstrap).find('input').attributes('disabled')).toBeDefined()
    expect(fieldInput(wrapper, 'run before the first start', bootstrap).find('input').attributes('disabled')).toBeUndefined()

    form.bootstrapEnabled = true
    await nextTick()
    expect(fieldInput(wrapper, 'command', bootstrap).find('input').attributes('disabled')).toBeUndefined()
    wrapper.unmount()
  })

  it('shows the page’s explicit-IPv4 box only while bind is custom', async () => {
    const { wrapper, form } = mountForm('page', { bind: 'local', customBind: '' })
    expect(wrapper.text()).not.toContain('ipv4 address')

    form.bind = 'custom'
    await nextTick()
    expect(wrapper.text()).toContain('ipv4 address')
    wrapper.unmount()
  })

  it('fills the sheet’s log-buffer placeholder from the inherited default', () => {
    const { wrapper } = mountForm('sheet', { logBufferLines: '', label: '', id: '', command: '' })
    const input = fieldInput(wrapper, 'log buffer lines').find('input')
    expect(input.attributes('placeholder')).toBe('inherited (500)')
    wrapper.unmount()
  })

  /** Attached to the document: a detached mount cannot hold focus. */
  it('moves focus to the field an entry point asks for', async () => {
    const form = reactive<Record<string, string | boolean>>({ id: '', label: '', command: '' })
    const wrapper = mount(ServerFormFields, {
      props: { variant: 'sheet', form },
      slots: { lifecycle: '<div class="lifecycle-slot" />' },
      attachTo: document.body,
    })
    ;(wrapper.vm as unknown as { focusField: (key: string) => void }).focusField('id')
    await nextTick()

    expect((document.activeElement as HTMLInputElement | null)?.getAttribute('placeholder')).toBe('e.g. my-server')
    wrapper.unmount()
  })

  /** The secret-values block must sit under the `secretEnv` names; the failure is positional, so is the assertion. */
  it('draws an anchored slot right after its field, in that field’s own grid', () => {
    const form = reactive<Record<string, string | boolean>>({ label: '', command: '', dataEnvs: '', secretEnv: '', backupPaths: '' })
    const wrapper = mount(ServerFormFields, {
      props: { variant: 'page', form },
      slots: { 'secret-values': '<div class="secret-values-slot" />' },
    })

    const slot = wrapper.find('.secret-values-slot')
    expect(slot.exists(), 'the page must render the anchored slot').toBe(true)

    const anchor = fieldInput(wrapper, 'secret env names')
    const grid = anchor.element.parentElement!
    expect(grid.classList.contains('grid')).toBe(true)
    expect(slot.element.parentElement).toBe(grid)
    expect([...grid.children].indexOf(anchor.element) + 1).toBe([...grid.children].indexOf(slot.element))

    const panes = wrapper.findAll('.pane')
    const processPane = panes.find(pane => pane.find('.pane__title').text() === 'process')!
    expect(processPane.element.contains(slot.element)).toBe(true)

    wrapper.unmount()
  })
})
