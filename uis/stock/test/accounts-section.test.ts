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

  /** A stand-in panel: records every write, answers a created account, answers the list empty. */
  function stubPanel(sent: Array<{ method: string, body: Record<string, unknown> }>): void {
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET'
      if (method !== 'GET') {
        sent.push({ method, body: JSON.parse(String(init!.body)) })
        return new Response(JSON.stringify({ account: { id: 'agent', label: 'agent', scopes: ['read'], enabled: true, isDefault: false, short: false, createdAt: 1, updatedAt: 2 }, secret: 'x' }), { status: 201, headers: { 'content-type': 'application/json' } })
      }
      return new Response(JSON.stringify({ accounts: [] }), { status: 200, headers: { 'content-type': 'application/json' } })
    }))
  }

  const workspaces = [{ id: 'default', label: 'Default' }, { id: 'staging', label: 'Staging' }]
  /** The same id in two workspaces, plus one only the default declares. */
  const servers = [{ workspaceId: 'default', id: 'gateway' }, { workspaceId: 'staging', id: 'gateway' }, { workspaceId: 'default', id: 'files' }]

  /** The grant's checkboxes: each is labelled with its id, never with a workspace alone. */
  const grantLabels = (wrapper: ReturnType<typeof mount>): string[] =>
    (wrapper as any).findAll('label').filter((node: any) => /^(?:gateway|files)/.test(node.text())).map((node: any) => node.text())

  async function openGrant(wrapper: ReturnType<typeof mount>): Promise<void> {
    const buttons = () => (wrapper as any).findAll('button') as Array<{ text: () => string, trigger: (event: string) => Promise<void> }>
    await buttons().find(node => node.text() === 'Create account')!.trigger('click')
    const id = (wrapper as any).findAll('input').find((node: any) => (node.element as HTMLInputElement).placeholder === 'admin')!
    await id.setValue('agent')
  }

  it('grants start, stop and restart on named servers: a list, or an explicit none', async () => {
    const sent: Array<{ method: string, body: Record<string, unknown> }> = []
    stubPanel(sent)
    const wrapper = mount(AccountsSection, { props: { workspaces, servers } })
    await new Promise(resolve => setTimeout(resolve, 50))
    const button = (label: string) => wrapper.findAll('button').find(node => node.text() === label)!
    await openGrant(wrapper)

    // The grant's own "Only these" is the second one on the form; it opens the picker.
    await wrapper.findAll('button').filter(node => node.text() === 'Only these')[1]!.trigger('click')
    expect(button('Create account').attributes('disabled'), 'an empty selection is not a grant').toBeDefined()
    expect(grantLabels(wrapper), 'one id in two workspaces is one checkbox, both workspaces named').toEqual(['filesdefault', 'gatewaydefault, staging'])
    await wrapper.findAll('label').find(node => node.text().startsWith('gateway'))!.get('input').trigger('change')
    await button('Create account').trigger('click')
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(sent.at(-1)!.body, 'a list is the ids it names').toMatchObject({ servers: ['gateway'] })

    // "No server" is its own mode: an explicit empty list, which is not the same as no narrowing.
    await button('Close').trigger('click')
    await openGrant(wrapper)
    await button('No server').trigger('click')
    await button('Create account').trigger('click')
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(sent.at(-1)!.body, 'no server is an empty list, not an omitted key').toMatchObject({ servers: [] })
    wrapper.unmount()
    vi.unstubAllGlobals()
  })

  it('offers only the servers of the workspaces the account may use', async () => {
    const sent: Array<{ method: string, body: Record<string, unknown> }> = []
    stubPanel(sent)
    const wrapper = mount(AccountsSection, { props: { workspaces, servers } })
    await new Promise(resolve => setTimeout(resolve, 50))
    await openGrant(wrapper)
    await wrapper.findAll('button').filter(node => node.text() === 'Only these')[1]!.trigger('click')
    expect(grantLabels(wrapper), 'unrestricted workspaces: every declared server').toEqual(['filesdefault', 'gatewaydefault, staging'])

    // A workspace limit narrows the grant: `files` lives in a workspace the account cannot use.
    await wrapper.findAll('button').filter(node => node.text() === 'Only these')[0]!.trigger('click')
    await wrapper.findAll('label').find(node => node.text().includes('Staging'))!.get('input').trigger('change')
    expect(grantLabels(wrapper), 'only the reachable workspace is named, and an unreachable server is not offered').toEqual(['gatewaystaging'])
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
    await button('End now').trigger('click')
    await new Promise(resolve => setTimeout(resolve, 20))

    await button('Edit').trigger('click')
    await button('1 h').trigger('click')
    expect(button('Save account').attributes('disabled'), 'a length alone gives nothing').toBeDefined()
    await wrapper.findAll('label').find(node => node.text() === 'admin')!.get('input').trigger('change')
    await button('Save account').trigger('click')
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
      await wrapper.findAll('button').find(node => node.text() === 'Create account')!.trigger('click')

      expect(wrapper.findAll('label').some(node => node.text().startsWith('apps'))).toBe(offered)
      wrapper.unmount()
      vi.unstubAllGlobals()
    }
  })
})
