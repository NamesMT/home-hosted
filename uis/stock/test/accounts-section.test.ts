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

  it('edits an account\'s label, scopes and workspace limit, and shows a refusal beside the form', async () => {
    const sent: Array<{ method: string, body: unknown }> = []
    let refuse = true
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET'
      if (method === 'PATCH') {
        sent.push({ method, body: JSON.parse(String(init!.body)) })
        if (refuse)
          return new Response(JSON.stringify({ message: 'the last admin account cannot drop admin', code: 'LAST_ACCOUNT' }), { status: 409, headers: { 'content-type': 'application/json' } })
        return new Response(JSON.stringify({ account: { id: 'ops', label: 'Ops', scopes: ['read'], workspaces: ['staging'], enabled: true, isDefault: false, short: false, createdAt: 1, updatedAt: 2 } }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return new Response(JSON.stringify({
        accounts: [{ id: 'ops', label: 'ops', scopes: ['read', 'admin'], enabled: true, isDefault: false, short: false, createdAt: 1, updatedAt: 1 }],
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }))
    const wrapper = mount(AccountsSection, { props: { workspaces: [{ id: 'default', label: 'Default' }, { id: 'staging', label: 'Staging' }] } })
    await new Promise(resolve => setTimeout(resolve, 50))
    const button = (label: string) => wrapper.findAll('button').find(node => node.text() === label)!

    await button('Edit').trigger('click')
    await wrapper.findAll('input').find(node => (node.element as HTMLInputElement).value === 'ops')!.setValue('Ops')
    const scope = (name: string) => wrapper.findAll('label').find(node => node.text().startsWith(name))!.get('input')
    await scope('admin').trigger('change')
    await button('Only these').trigger('click')
    expect(button('Save account').attributes('disabled'), 'an empty "only these" is not a limit').toBeDefined()
    await wrapper.findAll('label').find(node => node.text().includes('Staging'))!.get('input').trigger('change')
    await button('Save account').trigger('click')
    await new Promise(resolve => setTimeout(resolve, 20))

    expect(sent[0]!.body).toEqual({ label: 'Ops', scopes: ['read'], workspaces: ['staging'] })
    expect(wrapper.get('[role="alert"]').text()).toContain('the last admin account cannot drop admin')

    refuse = false
    await button('Save account').trigger('click')
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(wrapper.find('[role="alert"]').exists(), 'a saved edit closes the form').toBe(false)
    wrapper.unmount()
    vi.unstubAllGlobals()
  })
})
