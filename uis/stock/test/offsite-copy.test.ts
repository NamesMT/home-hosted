// @vitest-environment happy-dom
import { offsiteForm } from '@shared/backup-offsite-form'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { reactive } from 'vue'
import OffsiteCopy from '../src/components/settings/OffsiteCopy.vue'
import { backupsBaseline, backupsPatch } from '../src/components/settings/settingsForm'

const last = { archive: 'a.zip', automatic: true, status: 'failed' as const, at: 1_700_000_000_000, reason: 'the copy command failed (exit 7): remote said no' }

describe('the off-site copy block', () => {
  it('says why copies fail and names the placeholders as they are typed', () => {
    const form = reactive({ ...offsiteForm(undefined), enabled: true })
    const section = mount(OffsiteCopy, { props: { form, copies: { last, failing: { since: 1_700_000_000_000, archive: 'a.zip', reason: last.reason } } } })
    expect(section.text()).toContain('failing since')
    expect(section.get('[role="status"]').text()).toMatch(/a\.zip.*Copy failed.*remote said no/)
    expect(section.text()).toContain('{archive} is the archive\'s path')
    expect(section.text()).not.toContain('Whoever can read the second place')
  })

  it('saves what was edited, and only that', () => {
    const policy = { enabled: true, keep: 5, includePaths: [], schedule: { intervalMs: 0, keep: 7 } }
    const baseline = backupsBaseline(policy)
    expect(backupsPatch(policy, baseline)).toEqual({})
    expect(backupsPatch(policy, { ...baseline, offsite: { ...baseline.offsite, command: 'scp' } })).toEqual({ offsite: { command: 'scp' } })
  })
})
