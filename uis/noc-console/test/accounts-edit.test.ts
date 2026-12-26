// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import AccountsSection from '@/components/AccountsSection.vue'

describe('the accounts section', () => {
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

    await button('edit').trigger('click')
    await wrapper.findAll('input').find(node => (node.element as HTMLInputElement).value === 'ops')!.setValue('Ops')
    const scope = (name: string) => wrapper.findAll('label').find(node => node.text().trim().startsWith(name))!.get('input')
    await scope('admin').trigger('change')
    await button('only these').trigger('click')
    expect(button('save account').attributes('disabled'), 'an empty "only these" is not a limit').toBeDefined()
    await wrapper.findAll('label').find(node => node.text().includes('Staging'))!.get('input').trigger('change')
    await button('save account').trigger('click')
    await new Promise(resolve => setTimeout(resolve, 20))

    expect(sent[0]!.body).toEqual({ label: 'Ops', scopes: ['read'], workspaces: ['staging'] })
    expect(wrapper.get('[role="alert"]').text()).toContain('the last admin account cannot drop admin')

    refuse = false
    await button('save account').trigger('click')
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(wrapper.find('[role="alert"]').exists(), 'a saved edit closes the form').toBe(false)
    wrapper.unmount()
    vi.unstubAllGlobals()
  })

  it('gives extra scopes for a while, and ends them', async () => {
    const sent: unknown[] = []
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'PATCH')
        sent.push(JSON.parse(String(init.body)))
      const account = { id: 'agents', label: 'agents', scopes: ['read'], temporary: { scopes: ['proxy'], until: 1_800_000_000_000 }, enabled: true, isDefault: false, short: false, createdAt: 1, updatedAt: 1 }
      return new Response(JSON.stringify(init?.method === 'PATCH' ? { account } : { accounts: [account] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }))
    const wrapper = mount(AccountsSection)
    await new Promise(resolve => setTimeout(resolve, 50))
    const button = (label: string) => wrapper.findAll('button').find(node => node.text() === label)!
    expect(wrapper.text()).toContain('+ proxy until')
    await button('end now').trigger('click')
    await new Promise(resolve => setTimeout(resolve, 20))

    await button('edit').trigger('click')
    await button('1 h').trigger('click')
    expect(button('save account').attributes('disabled'), 'a length alone gives nothing').toBeDefined()
    await wrapper.findAll('label').find(node => node.text() === 'admin')!.get('input').trigger('change')
    await button('save account').trigger('click')
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(sent).toEqual([{ temporary: null }, { scopes: ['read'], workspaces: null, temporary: { scopes: ['admin'], minutes: 60 } }])
    wrapper.unmount()
    vi.unstubAllGlobals()
  })

  it('offers the `apps` scope only where the panel\'s own catalogue has it', async () => {
    for (const [scopes, offered] of [[[{ scope: 'apps', workspaceLimited: true }], true], [[{ scope: 'read', workspaceLimited: true }], false]] as const) {
      vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ accounts: [], scopes }), { status: 200, headers: { 'content-type': 'application/json' } })))
      const wrapper = mount(AccountsSection)
      await new Promise(resolve => setTimeout(resolve, 50))
      await wrapper.findAll('button').find(node => node.text() === 'create account')!.trigger('click')

      expect(wrapper.findAll('label').some(node => node.text().startsWith('apps'))).toBe(offered)
      wrapper.unmount()
      vi.unstubAllGlobals()
    }
  })
})
