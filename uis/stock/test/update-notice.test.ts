// @vitest-environment happy-dom
import type { UpdateView } from '@shared/contracts'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import UpdateNotice from '../src/components/shell/UpdateNotice.vue'

const available: UpdateView = {
  available: true,
  latest: '0.25.0',
  releaseUrl: 'https://github.com/NamesMT/home-hosted/releases/tag/v0.25.0',
  checkedAt: 1,
  error: null,
  notes: [{ version: '0.25.0', text: 'Run <img src=x onerror=alert(1)> migrate' }],
  notesOmitted: 2,
}

describe('the update notice', () => {
  it('names the release, how to update and where to read about it', () => {
    const wrapper = mount(UpdateNotice, { props: { update: available } })
    expect(wrapper.text()).toContain('home-hosted 0.25.0 is out.')
    expect(wrapper.text()).toContain('npm install -g home-hosted@latest')
    expect(wrapper.get('a').attributes('href')).toBe(available.releaseUrl)
  })

  it('shows what must be done as text, never as markup', () => {
    const wrapper = mount(UpdateNotice, { props: { update: available } })
    expect(wrapper.get('summary').text()).toContain('3')
    expect(wrapper.text()).toContain('<img src=x onerror=alert(1)>')
    expect(wrapper.find('img').exists()).toBe(false)
  })

  it('is absent while the check is off, current or failing', () => {
    for (const update of [null, { ...available, available: false }, { ...available, available: false, latest: null, error: 'down' }])
      expect(mount(UpdateNotice, { props: { update } }).text()).toBe('')
  })
})
