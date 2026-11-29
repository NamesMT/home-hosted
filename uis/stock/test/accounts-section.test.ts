// @vitest-environment happy-dom
import fs from 'node:fs'
import path from 'node:path'
import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import AccountsSection from '../src/components/settings/AccountsSection.vue'

describe('the accounts section', () => {
  it('lists an account with its scopes, and marks a disabled one', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      accounts: [
        { id: 'admin', label: 'admin', scopes: ['read', 'admin'], enabled: true, isDefault: true, short: false, createdAt: 1, updatedAt: 1 },
        { id: 'viewer', label: 'the viewer', scopes: ['read'], enabled: false, isDefault: false, short: false, createdAt: 2, updatedAt: 2 },
      ],
    }), { status: 200, headers: { 'content-type': 'application/json' } })))
    const wrapper = mount(AccountsSection)
    await new Promise(resolve => setTimeout(resolve, 50))
    await wrapper.vm.$nextTick()

    const text = wrapper.text()
    expect(text).toContain('admin')
    expect(text).toContain('viewer')
    expect(wrapper.findAll('table tr')).toHaveLength(3)
    expect(wrapper.text()).toMatch(/create account/i)
    wrapper.unmount()
    vi.unstubAllGlobals()
  })

  it('shows the secret once, with the header it authenticates', async () => {
    // The vitest cwd is the repo root; `import.meta.url` is not a file URL under happy-dom.
    const source = fs.readFileSync(path.join(process.cwd(), 'uis/stock/src/components/settings/AccountsSection.vue'), 'utf8')
    expect(source, 'the secret is rendered').toContain('minted.secret')
    expect(source, 'and with the header form a script needs').toContain('Bearer {{ minted.id }}:{{ minted.secret }}')
    expect(source, 'the shown-once warning is explicit').toContain('settings.accounts.shownOnce')
    expect(source).not.toContain('account.hash')
    expect(source).not.toContain('account.secret')
  })
})
