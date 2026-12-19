// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { nextTick } from 'vue'

/** A state frame rebuilds every job entry, so the sheet sees a new object for the same job each second. */
function job(overrides: Record<string, unknown> = {}) {
  return {
    id: 'nightly-backup',
    label: 'Nightly backup',
    enabled: true,
    command: './backup.sh',
    args: ['--full'],
    schedule: '0 3 * * *',
    running: false,
    secretEnv: [],
    secretEnvSet: [],
    ...overrides,
  }
}

async function mountSheet() {
  const JobSheet = (await import('../src/components/JobSheet.vue')).default
  const wrapper = mount(JobSheet, {
    props: { open: true, now: new Date(2026, 2, 10, 9, 30).getTime(), job: job() },
    slots: { 'secret-values': '<div class="secret-values-slot" />' },
  })
  await nextTick()
  return wrapper
}

describe('the job sheet keeps what a person typed', () => {
  /**
   * The panel publishes a new state frame every second, and each frame carries a fresh object for
   * every job. Filling the form from `props.job` on every change therefore erased an edit in
   * progress once a second — a person could never finish typing a schedule.
   */
  it('survives the same job arriving as a new object', async () => {
    const wrapper = await mountSheet()

    const label = wrapper.findAll('input').find(node => node.element.value === 'Nightly backup')
    expect(label, 'the label field must be rendered').toBeDefined()
    await label!.setValue('Edited label')

    // The next frame: same job, new identity, nothing actually changed.
    await wrapper.setProps({ job: job() })
    await nextTick()

    // Re-query: a re-render may replace the node, so the earlier reference could be stale.
    const after = wrapper.findAll('input').find(node => node.element.value === 'Edited label' || node.element.value === 'Nightly backup')
    expect(after?.element.value, 'a re-render must not discard the edit').toBe('Edited label')
  })

  it('still refills when the sheet is pointed at a different job', async () => {
    const wrapper = await mountSheet()
    await wrapper.setProps({ job: job({ id: 'other', label: 'Other job', command: './other.sh' }) })
    await nextTick()

    const label = wrapper.findAll('input').find(node => node.element.value === 'Other job')
    expect(label, 'a different job must fill the form').toBeDefined()
  })
})
