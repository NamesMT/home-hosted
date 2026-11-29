// @vitest-environment happy-dom
import type { ServerStatus } from '@shared/contracts'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import StatusPill from '../src/components/ui/StatusPill.vue'
import { statusLabel, statusMeta } from '../src/lib/status'

describe('a status this UI does not know', () => {
  it('renders as it came, in a neutral tone', () => {
    const wrapper = mount(StatusPill, { props: { status: 'hibernating' as ServerStatus, health: 'degraded' as never } })
    expect(wrapper.text()).toContain('hibernating')
    expect(statusMeta('hibernating').tone).toBe('neutral')
    expect(statusLabel('hibernating')).toBe('hibernating')
    wrapper.unmount()
  })

  it('still labels a known one from the catalog', () => {
    expect(statusMeta('crashed')).toMatchObject({ labelKey: 'status.crashed', tone: 'danger' })
  })
})
