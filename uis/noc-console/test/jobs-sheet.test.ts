// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { nextTick } from 'vue'

/**
 * Asserts the position, since a renderer ignoring the anchor would still pass a catalogue test.
 * The secret block is stubbed: only where its markup lands is under test.
 */
async function mountSheet() {
  const JobSheet = (await import('../src/components/JobSheet.vue')).default
  const wrapper = mount(JobSheet, {
    props: {
      open: true,
      now: new Date(2026, 2, 10, 9, 30).getTime(),
      job: {
        id: 'nightly-backup',
        label: 'Nightly backup',
        enabled: true,
        command: './backup.sh',
        args: ['--full'],
        schedule: '0 3 * * *',
        running: false,
        secretEnv: ['BACKUP_TOKEN'],
        secretEnvSet: [],
      },
    },
    slots: { 'secret-values': '<div class="secret-values-slot" />' },
  })
  await nextTick()
  return wrapper
}

describe('the job sheet', () => {
  it('draws the anchored secret-values slot immediately after the names field', async () => {
    const wrapper = await mountSheet()

    const names = wrapper.findAll('label').find(node => node.text().startsWith('secret env names'))
    expect(names, 'the names field must be rendered').toBeDefined()
    const slot = wrapper.find('.secret-values-slot')
    expect(slot.exists(), 'the slot must be rendered').toBe(true)

    const grid = names!.element.parentElement!
    expect(slot.element.parentElement).toBe(grid)
    expect([...grid.children].indexOf(names!.element) + 1).toBe([...grid.children].indexOf(slot.element))

    const group = wrapper.findAll('.group').find(node => node.find('.group__title').text() === 'secret environment')!
    expect(group.element.contains(slot.element), 'the slot belongs in the names’ own group').toBe(true)

    wrapper.unmount()
  })

  it('shows the id read-only when editing, with the reason', async () => {
    const wrapper = await mountSheet()
    const id = wrapper.findAll('label').find(node => node.text().startsWith('id'))!.find('input')
    expect((id.element as HTMLInputElement).value).toBe('nightly-backup')
    expect(id.attributes('disabled'), 'the id cannot be changed').toBeDefined()
    expect(wrapper.text()).toContain('cannot be changed')
    wrapper.unmount()
  })

  it('previews the schedule under its field, and refuses one that does not parse inside the sheet', async () => {
    const wrapper = await mountSheet()
    expect(wrapper.find('.schedule-preview').text()).toContain('daily at 03:00')

    const schedule = wrapper.findAll('label').find(node => node.text().startsWith('schedule'))!.find('input')
    await schedule.setValue('0 99 * * *')
    expect(wrapper.find('.schedule-preview__problem').text()).toMatch(/hour/)
    expect(wrapper.find('button[type="submit"]').attributes('disabled'), 'a broken schedule cannot be saved').toBeDefined()

    const daily = wrapper.findAll('.schedule-preview button').find(node => node.text() === 'weekly')!
    await daily.trigger('click')
    expect((schedule.element as HTMLInputElement).value).toBe('0 3 * * 1')
    wrapper.unmount()
  })

  it('asks for an id only when creating one', async () => {
    const wrapper = await mountSheet()
    await wrapper.setProps({ job: null })
    await nextTick()
    const id = wrapper.findAll('label').find(node => node.text().startsWith('id'))!.find('input')
    expect(id.attributes('disabled'), 'a new job needs an id typed in').toBeUndefined()
    expect((id.element as HTMLInputElement).value).toBe('')
    wrapper.unmount()
  })
})
